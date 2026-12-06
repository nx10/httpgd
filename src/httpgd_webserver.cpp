
#include "httpgd_webserver.h"

#define CROW_MAIN
#include <R_ext/Print.h>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <compat/optional.hpp>
#include <condition_variable>
#include <cstring>
#include <functional>
#include <memory>
#include <stdexcept>
#include <sys/stat.h>
#include <utility>
#include <vector>

#include <crow.h>
#include <fmt/format.h>

#include "httpgd_version.h"
#include "optional_lex.h"

namespace httpgd
{
namespace web
{
namespace
{
const char* HTTPGD_CLIENT_INFO = "httpgd " HTTPGD_VERSION;

// /plot limits: width and height in pixels, zoom as scale factor. The area
// cap bounds raster memory (4 bytes per pixel).
constexpr int PLOT_SIZE_MAX = 10000;
constexpr long long PLOT_AREA_MAX = 50000000;
constexpr double PLOT_ZOOM_MIN = 0.01;
constexpr double PLOT_ZOOM_MAX = 100;

// How long a request waits for R's main thread to start a re-render, remove
// or clear; a started call is always waited for. Busy R on Windows still runs
// tasks every so often (measured: ~0.5 s in Sys.sleep(), ~1 s in a curl
// download). Busy R elsewhere (a long computation, or an event loop that runs
// no input handlers, like Rserve's) may not do so for minutes: the viewer
// then gets the stored plot.
constexpr uint32_t R_WAIT_MS = 1500;
constexpr std::uint16_t REQUEST_WORKERS = 4;
constexpr const char* R_BUSY_MESSAGE =
    "R is busy and did not process the request in time. Try again when R is idle.";

crow::response r_busy_response()
{
  return crow::response(crow::status::SERVICE_UNAVAILABLE, "text/plain", R_BUSY_MESSAGE);
}

crow::response closing_response()
{
  return crow::response(crow::status::SERVICE_UNAVAILABLE, "text/plain",
                        "The device is closing.");
}

inline crow::json::wvalue device_state_json(const unigd_device_state& state)
{
  return crow::json::wvalue(
      {{"upid", state.upid}, {"hsize", state.hsize}, {"active", state.active}});
}

struct plot_return : public crow::returnable
{
  std::string dump() const override
  {
    return std::string(m_render.buffer, m_render.buffer + m_render.size);
  }

  plot_return(const unigd_renderer_info& t_info, unigd_render_access t_render)
      : crow::returnable(t_info.mime), m_render(std::move(t_render))
  {
  }

  ~plot_return() = default;

 private:
  const unigd_render_access m_render;
};

inline std::experimental::optional<UNIGD_PLOT_ID> req_find_id(
    unigd_api_v1* api, UNIGD_HANDLE ugd_handle, const crow::query_string& params)
{
  if (!api)
  {
    return std::experimental::nullopt;
  }
  const auto p_id = param_to<UNIGD_PLOT_ID>(params.get("id"));
  const auto p_index = param_to<UNIGD_PLOT_ID>(params.get("index"));
  if (!p_id && !p_index)
  {
    return std::experimental::nullopt;
  }

  // Check the id exists; unigd treats unknown ids as the last plot
  std::experimental::optional<UNIGD_PLOT_ID> re = std::experimental::nullopt;
  unigd_find_results qr;
  const auto handle = p_id ? api->device_plots_find(ugd_handle, 0, 0, &qr)
                           : api->device_plots_find(ugd_handle, *p_index, 1, &qr);
  for (UNIGD_PLOT_INDEX i = 0; i < qr.size; ++i)
  {
    if (!p_id || qr.ids[i] == *p_id)
    {
      re = qr.ids[i];
      break;
    }
  }
  api->device_plots_find_destroy(handle);
  return re;
}

// The newest plot's id, so that a request renders and probes the same plot.
inline std::experimental::optional<UNIGD_PLOT_ID> newest_id(unigd_api_v1* api,
                                                            UNIGD_HANDLE ugd_handle)
{
  std::experimental::optional<UNIGD_PLOT_ID> re = std::experimental::nullopt;
  unigd_find_results qr;
  const auto handle = api->device_plots_find(ugd_handle, -1, 1, &qr);
  if (qr.size > 0)
  {
    re = qr.ids[0];
  }
  api->device_plots_find_destroy(handle);
  return re;
}

// A single file name in the www directory: [A-Za-z0-9._-], no leading dot.
// Rejects separators, "..", drive letters and absolute paths.
bool is_static_file_name(const std::string& name)
{
  if (name.empty() || name.size() > 255 || name[0] == '.')
  {
    return false;
  }
  for (const char c : name)
  {
    const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                    (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-';
    if (!ok)
    {
      return false;
    }
  }
  return true;
}

bool is_route_name(const std::string& name)
{
  static const char* const routes[] = {"live", "state",  "plots", "plot",     "renderers",
                                       "info", "remove", "clear", "fonts.css"};
  for (const char* r : routes)
  {
    if (name == r)
    {
      return true;
    }
  }
  return false;
}

bool is_static_file(const std::string& wwwpath, const std::string& name)
{
  struct stat st;
  return is_static_file_name(name) && stat((wwwpath + "/" + name).c_str(), &st) == 0 &&
         S_ISREG(st.st_mode);
}

// Routes reverse proxies that keep their path prefix (code-server
// /absproxy/<port>/, jupyter-server-proxy /proxy/absolute/<port>/). Every
// route is a single segment, so a longer path is routed by its last segment:
// "/<prefix>/<name>" to "/<name>" and "/<prefix>/" to "/" (WebSocket). A
// prefix containing a route or file name (such as "/live/") is not a proxy
// prefix, so such paths and all others stay as they are.
void strip_path_prefix(std::string& url, const std::string& wwwpath)
{
  const auto last = url.rfind('/');
  if (last == 0 || last == std::string::npos || url[0] != '/')
  {
    return;
  }
  const auto name = url.substr(last + 1);
  if (!name.empty() && !is_static_file_name(name))
  {
    return;
  }
  for (std::size_t begin = 1; begin <= last;)
  {
    const auto end = url.find('/', begin);
    const auto segment = url.substr(begin, end - begin);
    if (is_route_name(segment) || is_static_file(wwwpath, segment))
    {
      return;
    }
    begin = end + 1;
  }
  url = "/" + name;
}

// Content-Disposition for a client supplied file name. Drops control
// characters (no header injection) and replaces quotes, backslashes and path
// separators. Non-ASCII names get an RFC 5987 filename* next to the ASCII
// fallback.
std::string content_disposition(const std::string& name)
{
  std::string ascii;
  std::string utf8;
  bool non_ascii = false;
  for (const char ch : name)
  {
    const auto c = static_cast<unsigned char>(ch);
    if (c < 0x20 || c == 0x7f)
    {
      continue;
    }
    const char safe = (c == '"' || c == '\\' || c == '/' || c == ':') ? '_' : ch;
    utf8 += safe;
    if (c < 0x80)
    {
      ascii += safe;
    }
    else
    {
      non_ascii = true;
      if (c >= 0xc0)  // one '_' per UTF-8 sequence
      {
        ascii += '_';
      }
    }
  }
  if (ascii.size() > 255)
  {
    ascii.resize(255);
  }
  if (ascii.empty())
  {
    ascii = "plot";
  }
  std::string value = "attachment; filename=\"" + ascii + "\"";
  if (non_ascii)
  {
    static const char hex[] = "0123456789ABCDEF";
    value += "; filename*=UTF-8''";
    for (const char ch : utf8)
    {
      const auto c = static_cast<unsigned char>(ch);
      if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
          std::strchr("!#$&+-.^_`|~", c) != nullptr)
      {
        value += ch;
      }
      else
      {
        value += '%';
        value += hex[c >> 4];
        value += hex[c & 0xf];
      }
    }
  }
  return value;
}

// The content comparison is constant time; only the length can leak.
bool equal_constant_time(const std::string& a, const std::string& b)
{
  if (a.size() != b.size())
  {
    return false;
  }
  unsigned char diff = 0;
  for (std::size_t i = 0; i < a.size(); ++i)
  {
    diff |= static_cast<unsigned char>(a[i] ^ b[i]);
  }
  return diff == 0;
}

}  // namespace

void HttpgdLogHandler::log(std::string message, crow::LogLevel level)
{
  std::string prefix;
  switch (level)
  {
    case crow::LogLevel::Debug:
      prefix = "DEBUG   ";
      break;
    case crow::LogLevel::Info:
      prefix = "INFO    ";
      break;
    case crow::LogLevel::Warning:
      prefix = "WARNING ";
      break;
    case crow::LogLevel::Error:
      prefix = "ERROR   ";
      break;
    case crow::LogLevel::Critical:
      prefix = "CRITICAL";
      break;
  }
  // if (m_api)
  //     m_api->log(std::string("(") + timestamp() + std::string(") [") + prefix +
  //     std::string("] ") + message);
}

std::string HttpgdLogHandler::timestamp()
{
  char date[32];
  time_t t = time(0);

  tm my_tm;

#if defined(_MSC_VER) || defined(__MINGW32__)
#ifdef CROW_USE_LOCALTIMEZONE
  localtime_s(&my_tm, &t);
#else
  gmtime_s(&my_tm, &t);
#endif
#else
#ifdef CROW_USE_LOCALTIMEZONE
  localtime_r(&t, &my_tm);
#else
  gmtime_r(&t, &my_tm);
#endif
#endif

  size_t sz = strftime(date, sizeof(date), "%Y-%m-%d %H:%M:%S", &my_tm);
  return std::string(date, date + sz);
}

bool WebServer::TokenGuard::valid(const crow::request& req) const
{
  if (!m_use_token)
  {
    return true;
  }
  std::experimental::optional<std::string> user_token = std::experimental::nullopt;
  const auto f_header_token = req.headers.find("X-HTTPGD-TOKEN");
  if (f_header_token != req.headers.end())
  {
    user_token = f_header_token->second;
  }
  else
  {
    user_token = param_to<std::string>(req.url_params.get("token"));
  }
  return user_token && equal_constant_time(*user_token, m_token);
}

void WebServer::TokenGuard::before_handle(crow::request& req, crow::response& res,
                                          context& ctx)
{
  if (!valid(req))
  {
    res.code = crow::UNAUTHORIZED;
    res.end();
  }
}

void WebServer::TokenGuard::after_handle(crow::request& req, crow::response& res,
                                         context& ctx)
{
}

WebServer::WebServer(const HttpgdServerConfig& t_conf)
    : m_api(ugd::api), m_conf(t_conf), m_app(), m_mtx_update_subs(), m_update_subs()
{
  // Crow's log handler is global: install one that outlives every server,
  // once, before any server thread logs.
  static HttpgdLogHandler log_handler;
  static const bool log_handler_set = []()
  {
    crow::logger::setHandler(&log_handler);
    return true;
  }();
  (void)log_handler_set;

  m_client.close = [](void* client_data)
  {
    static_cast<WebServer*>(client_data)->device_close();
  };
  m_client.start = [](void* client_data)
  {
    static_cast<WebServer*>(client_data)->device_start();
  };
  m_client.state_change = [](void* client_data)
  {
    static_cast<WebServer*>(client_data)->device_state_change();
  };
  m_client.info = [](void* client_data)
  {
    return HTTPGD_CLIENT_INFO;
  };

  if (m_api && ugd::api_revision >= 2)
  {
    unigd_renderer_info png;
    const auto png_handle = m_api->renderers_find("png", &png);
    m_auto_png = png_handle != nullptr;
    m_api->renderers_find_destroy(png_handle);
  }
}

bool WebServer::start()
{
  m_server_thread = std::thread(&WebServer::run, this);
  m_running = wait_for_start();
  return m_running;
}

bool WebServer::attach(int devnum)
{
  const auto handle =
      m_api->device_attach(devnum, &m_client, ugd::httpgd_client_id, this);
  {
    std::lock_guard<std::mutex> _(m_mtx_calls);
    m_ugd_handle = handle;
  }
  return handle != nullptr;
}

bool WebServer::shutdown()
{
  if (!stop_server())
  {
    abandon();
    return false;
  }
  if (m_server_thread.joinable())
  {
    m_server_thread.join();
  }
  return true;
}

std::string WebServer::status_info()
{
  std::size_t ws_count;
  {
    std::lock_guard<std::mutex> _(m_mtx_update_subs);
    ws_count = m_update_subs.size();
  }
  return fmt::format("unigd: {}; httpgd: " HTTPGD_VERSION "; WebSocket connections: {}",
                     m_api->info(), ws_count);
}

const HttpgdServerConfig& WebServer::get_config()
{
  return m_conf;
}

std::string WebServer::title()
{
  std::lock_guard<std::mutex> _(m_mtx_title);
  return m_conf.title;
}

void WebServer::set_title(const std::string& t_title)
{
  {
    std::lock_guard<std::mutex> _(m_mtx_title);
    m_conf.title = t_title;
  }
  device_state_change();
}

crow::json::wvalue WebServer::state_json(const unigd_device_state& state)
{
  auto json = device_state_json(state);
  json["title"] = title();
  json["id"] = m_conf.id;
  return json;
}

unsigned short WebServer::port()
{
  // Attached servers have started already (see start()).
  return m_running ? m_app.port() : 0;
}

void WebServer::device_start()
{
  // The server is started before attaching, so bind failures are reported
  // without leaving a client attached to the device.
}

void WebServer::setup()
{
  auto& cors = m_app.get_middleware<crow::CORSHandler>();
  if (m_conf.cors)
  {
    cors.global().origin("*").headers("X-HTTPGD-TOKEN", "*").expose("X-Httpgd-Renderer");
  }
  else
  {
    // CORSHandler sends "*" headers by default
    cors.global().ignore();
  }

  m_app.url_rewrite([this](std::string& url) { strip_path_prefix(url, m_conf.wwwpath); });

  if (m_conf.use_token)
  {
    auto& middle = m_app.get_middleware<TokenGuard>();
    middle.m_use_token = true;
    middle.m_token = m_conf.token;
  }

  // CROW_ROUTE(m_app, "/")
  // ([]()
  //  { return "httpgd server is running!"; });

  CROW_ROUTE(m_app, "/live")
      .CROW_MIDDLEWARES(m_app, TokenGuard)(
          [&](const crow::request&, crow::response& res)
          {
            const auto filepath = std::string(m_conf.wwwpath) + "/index.html";
            res.set_static_file_info_unsafe(filepath);
            res.end();
          });

  CROW_ROUTE(m_app, "/state")
      .CROW_MIDDLEWARES(m_app, TokenGuard)(
          [&]()
          {
            DeviceCall call(*this);
            if (!call)
            {
              return crow::response(crow::status::SERVICE_UNAVAILABLE);
            }
            if (m_api)
            {
              const auto state = m_api->device_state(call.handle());
              return crow::response(state_json(state));
            }
            return crow::response(crow::status::NOT_FOUND);
          });

  CROW_ROUTE(m_app, "/renderers")
      .CROW_MIDDLEWARES(m_app, TokenGuard)(
          [&]()
          {
            unigd_renderers_list renderers;
            if (m_api)
            {
              auto renderers_handle = m_api->renderers(&renderers);

              std::vector<crow::json::wvalue> a;
              a.reserve(renderers.size);
              for (uint64_t i = 0; i < renderers.size; ++i)
              {
                const auto& ren = renderers.entries[i];
                a.push_back(crow::json::wvalue({{"id", ren.id},
                                                {"mime", ren.mime},
                                                {"ext", ren.fileext},
                                                {"name", ren.name},
                                                {"type", ren.type},
                                                {"bin", !ren.text},
                                                {"descr", ren.description}}));
              }

              m_api->renderers_destroy(renderers_handle);
              return crow::response(crow::json::wvalue({{"renderers", a}}));
            }
            return crow::response(crow::status::NOT_FOUND);
          });

  CROW_ROUTE(m_app, "/plots")
      .CROW_MIDDLEWARES(m_app, TokenGuard)(
          [&](const crow::request& req)
          {
            DeviceCall call(*this);
            if (!call)
            {
              return crow::response(crow::status::SERVICE_UNAVAILABLE);
            }
            const auto p_index = param_to<int>(req.url_params.get("index"));
            const auto p_limit = param_to<int>(req.url_params.get("limit"));

            if (m_api)
            {
              UNIGD_FIND_HANDLE find_handle;
              unigd_find_results qr;
              find_handle = m_api->device_plots_find(call.handle(), p_index.value_or(0),
                                                     p_limit.value_or(0), &qr);

              std::vector<crow::json::wvalue> plot_list;
              plot_list.reserve(qr.size);
              for (UNIGD_PLOT_INDEX i = 0; i < qr.size; ++i)
              {
                plot_list.push_back(
                    crow::json::wvalue({{"id", fmt::format("{}", qr.ids[i])}}));
              }
              const auto sj = state_json(qr.state);
              m_api->device_plots_find_destroy(find_handle);

              return crow::response(
                  crow::json::wvalue({{"state", sj}, {"plots", plot_list}}));
            }
            return crow::response(crow::status::NOT_FOUND);
          });

  // A new plot size, remove and clear may wait for R's main thread: they run
  // on m_r_tasks, so Crow's request workers never wait for R.
  CROW_ROUTE(m_app, "/plot")
      .CROW_MIDDLEWARES(m_app, TokenGuard)(
          [&](const crow::request& req, crow::response& res)
          {
            auto call = std::make_shared<DeviceCall>(*this);
            if (!*call)
            {
              res = crow::response(crow::status::SERVICE_UNAVAILABLE);
              res.end();
              return;
            }
            // Without waiting: served unless R is needed.
            bool busy = false;
            auto now = plot_response(call->handle(), req.url_params, 0, false, &busy);
            if (busy && !defer(req, res,
                               [this, call, params = req.url_params]()
                               {
                                 bool b;
                                 return plot_response(call->handle(), params, R_WAIT_MS,
                                                      false, &b);
                               }))
            {
              // Too many requests wait for R already.
              now = plot_response(call->handle(), req.url_params, 0, true, &busy);
              if (busy)
              {
                now = r_busy_response();
                busy = false;
              }
            }
            if (!busy)
            {
              res = std::move(now);
              // dev.off() waits for device calls, not for the write.
              call.reset();
              res.end();
            }
          });

  CROW_ROUTE(m_app, "/info")
      .CROW_MIDDLEWARES(m_app, TokenGuard)(
          [&]()
          {
            return crow::json::wvalue({{"id", m_conf.id},
                                       {"version", "httpgd " HTTPGD_VERSION},
                                       {"unigd", m_api ? m_api->info() : ""}});
          });

  // Web fonts for pages that inline portable SVGs (empty without web fonts)
  CROW_ROUTE(m_app, "/fonts.css")
      .CROW_MIDDLEWARES(m_app, TokenGuard)(
          [&]()
          {
            crow::response res(m_conf.web_fonts_css);
            res.set_header("Content-Type", "text/css; charset=utf-8");
            return res;
          });

  CROW_ROUTE(m_app, "/remove")
      .CROW_MIDDLEWARES(m_app, TokenGuard)(
          [&](const crow::request& req, crow::response& res)
          {
            auto call = std::make_shared<DeviceCall>(*this);
            if (!*call)
            {
              res = crow::response(crow::status::SERVICE_UNAVAILABLE);
              res.end();
              return;
            }
            if (!defer(req, res, [this, call, params = req.url_params]()
                       { return remove_response(call->handle(), params); }))
            {
              res = r_busy_response();
              res.end();
            }
          });

  CROW_ROUTE(m_app, "/clear")
      .CROW_MIDDLEWARES(m_app, TokenGuard)(
          [&](const crow::request& req, crow::response& res)
          {
            auto call = std::make_shared<DeviceCall>(*this);
            if (!*call)
            {
              res = crow::response(crow::status::SERVICE_UNAVAILABLE);
              res.end();
              return;
            }
            if (!defer(req, res,
                       [this, call]() { return clear_response(call->handle()); }))
            {
              res = r_busy_response();
              res.end();
            }
          });

  // Server to client only: clients need no more than control frames.
  CROW_WEBSOCKET_ROUTE(m_app, "/")
      .max_payload(1024)
      .onaccept([&](const crow::request& req, void** /*userdata*/)
                { return m_app.get_middleware<TokenGuard>().valid(req); })
      .onopen(
          [&](crow::websocket::connection& conn)
          {
            CROW_LOG_INFO << "new websocket connection from " << conn.get_remote_ip();
            std::lock_guard<std::mutex> _(m_mtx_update_subs);
            m_update_subs.insert(&conn);
          })
      .onclose(
          [&](crow::websocket::connection& conn, const std::string& reason,
              uint16_t /*code*/)
          {
            CROW_LOG_INFO << "websocket connection closed: " << reason;
            std::lock_guard<std::mutex> _(m_mtx_update_subs);
            m_update_subs.erase(&conn);
          })
      .onmessage(
          [&](crow::websocket::connection& /*conn*/, const std::string& /*data*/,
              bool /*is_binary*/)
          {
            // Ignored: messages from one client are never forwarded to others.
          });

  // No token guard so static resources can be included in html
  CROW_ROUTE(m_app, "/<str>")
  (
      [&](crow::response& res, std::string s)
      {
        if (!is_static_file_name(s))
        {
          res.code = crow::NOT_FOUND;
          res.end();
          return;
        }
        // Checked name, so the path stays inside wwwpath (crow's sanitizing
        // helper would mangle the absolute wwwpath on Windows).
        res.set_static_file_info_unsafe(m_conf.wwwpath + "/" + s);
        res.end();
      });

  // Prevent Crow from intercepting SIGINT/SIGTERM - R must handle its own
  // signals, otherwise Ctrl+C breaks when running alongside plumber/Shiny.
  m_app.signal_clear();
  // Crow runs concurrency - 1 request workers (plus the accepting thread);
  // requests that wait for R run on m_r_tasks instead. A fixed count instead
  // of hardware_concurrency() avoids excessive threads on many-core machines.
  m_app.bindaddr(m_conf.host).port(m_conf.port).concurrency(REQUEST_WORKERS + 1);
}

crow::response WebServer::plot_response(UNIGD_HANDLE t_handle,
                                        const crow::query_string& t_params,
                                        uint32_t t_wait, bool t_stored_size, bool* t_busy)
{
  *t_busy = false;
  const char* q_width = t_params.get("width");
  const char* q_height = t_params.get("height");
  const char* q_zoom = t_params.get("zoom");
  const auto p_width = param_to<int>(q_width);
  const auto p_height = param_to<int>(q_height);
  const auto p_zoom = param_to<double>(q_zoom);
  const auto valid_size = [](const std::experimental::optional<int>& v)
  {
    return v && *v >= 1 && *v <= PLOT_SIZE_MAX;
  };
  if ((q_width && !valid_size(p_width)) || (q_height && !valid_size(p_height)) ||
      (q_zoom && !(p_zoom && std::isfinite(*p_zoom) && *p_zoom >= PLOT_ZOOM_MIN &&
                   *p_zoom <= PLOT_ZOOM_MAX)) ||
      (p_width && p_height &&
       static_cast<long long>(*p_width) * *p_height > PLOT_AREA_MAX))
  {
    return crow::response(crow::status::BAD_REQUEST);
  }
  double width, height, zoom;
  if (p_width && p_height)
  {
    zoom = p_zoom.value_or(1);
    width = (*p_width) / zoom;
    height = (*p_height) / zoom;
  }
  else
  {
    zoom = 1;
    width = p_width.value_or(-1);
    height = p_height.value_or(-1);
  }
  const auto p_download = param_to<const char*>(t_params.get("download"));
  if (t_stored_size)
  {
    if (p_download)
    {
      return r_busy_response();
    }
    width = -1;
    height = -1;
  }
  if (!m_api)
  {
    return crow::response(crow::status::NOT_FOUND);
  }
  auto p_found = req_find_id(m_api, t_handle, t_params);
  // No id or index selects the last plot; a given one must match
  if (!p_found && (t_params.get("id") || t_params.get("index")))
  {
    return crow::response(crow::status::NOT_FOUND);
  }
  if (!p_found)
  {
    p_found = newest_id(m_api, t_handle);
  }
  // No plot at all: unigd answers 404.
  const UNIGD_PLOT_ID p_id = p_found.value_or(-1);
  auto p_renderer = param_to<std::string>(t_params.get("renderer")).value_or("svg");
  if (p_renderer == "auto")
  {
    p_renderer = auto_renderer(t_handle, p_id, width, height, zoom,
                               param_to<bool>(t_params.get("inline")).value_or(false));
  }

  unigd_renderer_info rinfo;
  auto rinfo_handle = m_api->renderers_find(p_renderer.c_str(), &rinfo);
  if (!rinfo_handle)
  {
    return crow::response(crow::status::NOT_FOUND);
  }

  unigd_render_access render;
  UNIGD_CALL_STATUS status = UNIGD_CALL_FAILED;
  const auto render_handle =
      m_api->device_render_create_wait(t_handle, p_renderer.c_str(), p_id,
                                       {width, height, zoom}, &render, t_wait, &status);
  const bool busy = status == UNIGD_CALL_BUSY;
  // Busy without a wait: the caller retries with one, off this thread. R
  // did not start the re-render in time: exports get 503 (asking again later
  // helps) instead of the stored size.
  if (!render_handle || (busy && (t_wait == 0 || p_download)))
  {
    m_api->device_render_destroy(render_handle);
    m_api->renderers_find_destroy(rinfo_handle);
    if (busy && t_wait == 0)
    {
      *t_busy = true;
      return crow::response(crow::status::SERVICE_UNAVAILABLE);
    }
    return busy ? r_busy_response() : crow::response(crow::status::NOT_FOUND);
  }

  auto res = crow::response(plot_return(rinfo, std::move(render)));
  res.add_header("X-Httpgd-Renderer", p_renderer);
  m_api->device_render_destroy(render_handle);
  m_api->renderers_find_destroy(rinfo_handle);

  // R can not replay a plot with the display list inhibited, nor one it is
  // drawing on: unigd renders those at their stored size, also for exports.
  // Asking again without waiting, with the cheap meta renderer, tells (racy:
  // another request may replay the page to this size meanwhile).
  bool stored_size = busy || t_stored_size;
  if (!stored_size && (p_width || p_height))
  {
    unigd_render_access probe;
    UNIGD_CALL_STATUS probe_status = UNIGD_CALL_FAILED;
    m_api->device_render_destroy(m_api->device_render_create_wait(
        t_handle, "meta", p_id, {width, height, zoom}, &probe, 0, &probe_status));
    stored_size = probe_status == UNIGD_CALL_BUSY;
  }
  if (stored_size)
  {
    // Not the requested size, so not cached. When R was busy or drawing,
    // unigd notifies clients (new upid) once it is done, so they ask again.
    res.add_header("Cache-Control", "no-store");
  }
  if (p_download)
  {
    res.add_header("Content-Disposition", content_disposition(*p_download));
  }
  return res;
}

const char* WebServer::auto_renderer(UNIGD_HANDLE t_handle, UNIGD_PLOT_ID t_id,
                                     double t_width, double t_height, double t_zoom,
                                     bool t_inline)
{
  const char* svg = t_inline ? "svgp" : "svg";
  if (!m_auto_png)
  {
    return svg;
  }
  // The stored page: counted as R draws, so this never waits for R.
  unigd_plot_stats stats{};
  stats.size = sizeof(stats);
  if (!m_api->device_plot_stats(t_handle, t_id, &stats))
  {
    return svg;
  }
  // The device pixels of the render: the requested size, or the stored one.
  const double w = (t_width > 0 ? t_width : stats.width) * t_zoom;
  const double h = (t_height > 0 ? t_height : stats.height) * t_zoom;
  // The choice is kept per requested size: views of other sizes (thumbnails,
  // other windows) do not change it.
  const autorender::Choices::Key key{t_id,
                                     static_cast<int>(std::lround(t_width * t_zoom)),
                                     static_cast<int>(std::lround(t_height * t_zoom))};
  return m_auto.choose(key, autorender::element_count(stats), w * h) ? "png" : svg;
}

crow::response WebServer::remove_response(UNIGD_HANDLE t_handle,
                                          const crow::query_string& t_params)
{
  const auto p_id = req_find_id(m_api, t_handle, t_params);
  if (!p_id || !m_api)
  {
    return crow::response(crow::status::NOT_FOUND);
  }
  const auto status = m_api->device_plots_remove_wait(t_handle, *p_id, R_WAIT_MS);
  if (status == UNIGD_CALL_OK)
  {
    m_auto.remove(*p_id);
    return crow::response(state_json(m_api->device_state(t_handle)));
  }
  return status == UNIGD_CALL_BUSY ? r_busy_response()
                                   : crow::response(crow::status::NOT_FOUND);
}

crow::response WebServer::clear_response(UNIGD_HANDLE t_handle)
{
  if (!m_api)
  {
    return crow::response(crow::status::INTERNAL_SERVER_ERROR);
  }
  const auto status = m_api->device_plots_clear_wait(t_handle, R_WAIT_MS);
  if (status == UNIGD_CALL_OK)
  {
    m_auto.clear();
    return crow::response(state_json(m_api->device_state(t_handle)));
  }
  return status == UNIGD_CALL_BUSY ? r_busy_response()
                                   : crow::response(crow::status::NOT_FOUND);
}

bool WebServer::defer(const crow::request& t_req, crow::response& t_res,
                      std::function<crow::response()> t_fun)
{
  // Crow's res.end() must run on the connection's IO thread: Crow still
  // touches res after the handler returns, and end() writes to the socket
  // directly. So the response is built on the pool and handed over with a
  // post. The pending response keeps the connection alive until end(); Crow
  // (patched) closes the connection after it, so pipelined requests can not
  // reuse req and res meanwhile.
  auto pending = std::make_shared<PendingResponse>();
  pending->ioc = t_req.io_context;
  pending->res = &t_res;
  {
    std::lock_guard<std::mutex> _(m_mtx_calls);
    m_pending.push_back(pending);
  }
  const bool queued = m_r_tasks.post(
      [this, pending, fun = std::move(t_fun)]()
      {
        auto result = std::make_shared<crow::response>(closing_response());
        if (!m_closing)
        {
          try
          {
            *result = fun();
          }
          catch (...)
          {
            *result = crow::response(crow::status::INTERNAL_SERVER_ERROR);
          }
        }
        asio::post(*pending->ioc, [this, pending, result]()
                   { complete_pending(pending, std::move(*result)); });
      });
  if (!queued)
  {
    // The caller completes t_res now; nothing may touch it later.
    pending->done = true;
    std::lock_guard<std::mutex> _(m_mtx_calls);
    m_pending.remove(pending);
    if (m_pending.empty())
    {
      m_cv_calls.notify_all();
    }
  }
  return queued;
}

void WebServer::complete_pending(const std::shared_ptr<PendingResponse>& t_pending,
                                 crow::response t_result)
{
  // Unregisters on any exit, also if end() throws (a write to a gone client).
  struct unregister
  {
    WebServer* server;
    const std::shared_ptr<PendingResponse>& pending;

    ~unregister()
    {
      std::lock_guard<std::mutex> _(server->m_mtx_calls);
      server->m_pending.remove(pending);
      if (server->m_pending.empty())
      {
        server->m_cv_calls.notify_all();
      }
    }
  } guard{this, t_pending};

  {
    // An entry that is gone was completed already; its response may be in
    // use for the next request or freed.
    std::lock_guard<std::mutex> _(m_mtx_calls);
    if (std::find(m_pending.begin(), m_pending.end(), t_pending) == m_pending.end())
    {
      return;
    }
  }
  if (t_pending->done)
  {
    return;
  }
  t_pending->done = true;
  auto& res = *t_pending->res;
  // unigd fails calls once the device closes, right before it closes us.
  // Checked here, as late as possible, but still racy: a call completed
  // before m_closing is set stays 404. Real not-founds become 503 too.
  if (m_closing && t_result.code == crow::status::NOT_FOUND)
  {
    t_result = closing_response();
  }

  // Counted until the connection has written the response.
  struct writing_token
  {
    explicit writing_token(std::shared_ptr<Writing> t_writing)
        : writing(std::move(t_writing))
    {
      std::lock_guard<std::mutex> _(writing->mutex);
      ++writing->count;
    }

    ~writing_token()
    {
      {
        std::lock_guard<std::mutex> _(writing->mutex);
        --writing->count;
      }
      writing->cv.notify_all();
    }

    writing_token(const writing_token&) = delete;
    writing_token& operator=(const writing_token&) = delete;
    std::shared_ptr<Writing> writing;
  };

  // end() hands the token to the connection; a response that is complete
  // already (not expected here) would never release it.
  if (!res.is_completed())
  {
    res.deferred_token = std::make_shared<writing_token>(m_writing);
  }
  res.code = t_result.code;
  res.body = std::move(t_result.body);
  for (const auto& header : t_result.headers)
  {
    res.add_header(header.first, header.second);
  }
  res.end();  // res may be gone after this
}

WebServer::TaskPool::TaskPool(std::size_t t_threads, std::size_t t_max_queued)
    : m_max_queued(t_max_queued)
{
  for (std::size_t i = 0; i < t_threads; ++i)
  {
    m_threads.emplace_back(&TaskPool::work, this);
  }
}

WebServer::TaskPool::~TaskPool()
{
  {
    std::lock_guard<std::mutex> _(m_mutex);
    m_stop = true;
  }
  m_cv.notify_all();
  for (auto& t : m_threads)
  {
    t.join();
  }
}

bool WebServer::TaskPool::post(std::function<void()> t_task)
{
  {
    std::lock_guard<std::mutex> _(m_mutex);
    if (m_tasks.size() >= m_max_queued)
    {
      return false;
    }
    m_tasks.push_back(std::move(t_task));
  }
  m_cv.notify_one();
  return true;
}

void WebServer::TaskPool::work()
{
  for (;;)
  {
    std::function<void()> task;
    {
      std::unique_lock<std::mutex> lock(m_mutex);
      m_cv.wait(lock, [this]() { return m_stop || !m_tasks.empty(); });
      if (m_tasks.empty())
      {
        return;
      }
      task = std::move(m_tasks.front());
      m_tasks.pop_front();
    }
    try
    {
      task();
    }
    catch (...)
    {
    }
  }
}

void WebServer::run()
{
  // An exception escaping this thread would terminate R.
  try
  {
    setup();
    asio::error_code ec;
    asio::ip::make_address(m_conf.host, ec);
    if (ec)
    {
      throw std::runtime_error(fmt::format("invalid host address \"{}\"", m_conf.host));
    }
    if (!m_closing)
    {
      m_app.run();
    }
  }
  catch (const std::exception& e)
  {
    set_start_error(e.what());
  }
  catch (...)
  {
    set_start_error("unknown error");
  }
  m_server_done = true;
}

void WebServer::set_start_error(const std::string& t_error)
{
  std::lock_guard<std::mutex> _(m_mtx_start_error);
  if (m_start_error.empty())
  {
    m_start_error = t_error;
  }
}

std::string WebServer::start_error()
{
  std::lock_guard<std::mutex> _(m_mtx_start_error);
  return m_start_error.empty() ? "unknown error" : m_start_error;
}

bool WebServer::wait_for_start()
{
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
  while (!m_server_done)
  {
    if (m_app.wait_for_server_start(std::chrono::milliseconds(50)) ==
        std::cv_status::no_timeout)
    {
      return true;
    }
    if (std::chrono::steady_clock::now() > deadline)
    {
      set_start_error("timed out waiting for the server to start");
      return false;
    }
  }
  return false;
}

bool WebServer::stop_server()
{
  m_closing = true;
  // stop() is a no-op before the server exists, so wait until it is up or failed.
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
  while (!m_server_done)
  {
    if (m_app.wait_for_server_start(std::chrono::milliseconds(50)) ==
        std::cv_status::no_timeout)
    {
      m_app.stop();
      return true;
    }
    if (std::chrono::steady_clock::now() > deadline)
    {
      return false;
    }
  }
  return true;
}

void WebServer::abandon()
{
  // The server thread neither started nor failed. Joining could block R
  // forever, so leave the thread and this object behind.
  REprintf("httpgd: server thread did not stop, leaving it running.\n");
  if (m_server_thread.joinable())
  {
    m_server_thread.detach();
  }
}

WebServer::DeviceCall::DeviceCall(WebServer& t_server) : m_server(t_server)
{
  std::lock_guard<std::mutex> _(m_server.m_mtx_calls);
  m_handle = m_server.m_ugd_handle;
  m_ok = m_handle != nullptr && !m_server.m_closing;
  if (m_ok)
  {
    ++m_server.m_device_calls;
  }
}

WebServer::DeviceCall::~DeviceCall()
{
  if (!m_ok)
  {
    return;
  }
  std::lock_guard<std::mutex> _(m_server.m_mtx_calls);
  if (--m_server.m_device_calls == 0)
  {
    m_server.m_cv_calls.notify_all();
  }
}

void WebServer::device_close()
{
  {
    std::unique_lock<std::mutex> lock(m_mtx_calls);
    m_closing = true;
    // Requests in flight finish (unigd releases calls waiting for R, busy
    // right here) and their responses go out while the server still runs.
    const auto settled = [this]()
    {
      return m_device_calls == 0 && m_pending.empty();
    };
    if (!m_cv_calls.wait_for(lock, std::chrono::seconds(5), settled))
    {
      // Answer the rest now, so no client waits for a server that is gone.
      for (const auto& pending : m_pending)
      {
        asio::post(*pending->ioc,
                   [this, pending]() { complete_pending(pending, closing_response()); });
      }
      m_cv_calls.wait_for(lock, std::chrono::seconds(1),
                          [this]() { return m_pending.empty(); });
    }
  }
  {
    // Deferred responses still being written need the IO threads.
    std::unique_lock<std::mutex> lock(m_writing->mutex);
    m_writing->cv.wait_for(lock, std::chrono::seconds(5),
                           [this]() { return m_writing->count == 0; });
  }
  if (!stop_server())
  {
    // Never started, so no handler can use the device.
    if (m_api && m_ugd_handle)
    {
      m_api->device_destroy(m_ugd_handle);
      m_ugd_handle = nullptr;
    }
    abandon();
    return;
  }

  // unigd stops waiting for the R thread (busy right here) once the device is
  // closing, so handlers in flight return promptly.
  {
    std::unique_lock<std::mutex> lock(m_mtx_calls);
    m_cv_calls.wait(lock, [this]() { return m_device_calls == 0; });
  }

  if (m_server_thread.joinable())
  {
    m_server_thread.join();
  }
  {
    // Responses the IO threads did not complete in time never will be; each
    // holds the only reference to its connection.
    std::lock_guard<std::mutex> _(m_mtx_calls);
    for (const auto& pending : m_pending)
    {
      if (!pending->done)
      {
        pending->done = true;
        pending->res->abandon();
      }
    }
    m_pending.clear();
  }
  if (m_api && m_ugd_handle)
  {
    m_api->device_destroy(m_ugd_handle);
  }
  delete this;  // attention!
}

void WebServer::broadcast_state(const unigd_device_state& t_state)
{
  std::lock_guard<std::mutex> _(m_mtx_update_subs);
  for (auto u : m_update_subs)
  {
    u->send_text(state_json(t_state).dump());
  }
}

void WebServer::device_state_change()
{
  if (!m_api)
  {
    return;
  }
  const UNIGD_HANDLE handle = m_ugd_handle;
  if (!handle)
  {
    return;
  }
  const auto state = m_api->device_state(handle);
  broadcast_state(state);
}

}  // namespace web
}  // namespace httpgd
