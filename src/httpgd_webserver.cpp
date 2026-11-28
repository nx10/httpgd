
#include "httpgd_webserver.h"

#define CROW_MAIN
#include <chrono>
#include <cmath>
#include <compat/optional.hpp>
#include <condition_variable>
#include <cstring>
#include <memory>
#include <stdexcept>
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

// /plot limits: width and height in pixels, zoom as scale factor.
constexpr int PLOT_SIZE_MAX = 10000;
constexpr double PLOT_ZOOM_MIN = 0.01;
constexpr double PLOT_ZOOM_MAX = 100;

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

inline std::experimental::optional<UNIGD_PLOT_ID> req_find_id(unigd_api_v1* api,
                                                              UNIGD_HANDLE ugd_handle,
                                                              const crow::request& req)
{
  if (!api)
  {
    return std::experimental::nullopt;
  }
  const auto p_id = param_to<UNIGD_PLOT_ID>(req.url_params.get("id"));
  const auto p_index = param_to<UNIGD_PLOT_ID>(req.url_params.get("index"));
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

std::mutex& deferred_mutex()
{
  static std::mutex m;
  return m;
}

std::vector<std::pair<unigd_api_v1*, UNIGD_HANDLE>>& deferred_handles()
{
  static std::vector<std::pair<unigd_api_v1*, UNIGD_HANDLE>> v;
  return v;
}

}  // namespace

void release_deferred_handles()
{
  std::vector<std::pair<unigd_api_v1*, UNIGD_HANDLE>> handles;
  {
    std::lock_guard<std::mutex> _(deferred_mutex());
    handles.swap(deferred_handles());
  }
  for (const auto& h : handles)
  {
    h.first->device_destroy(h.second);
  }
}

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
  return user_token && (user_token.value() == m_token);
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
    : m_conf(t_conf), m_app(), m_mtx_update_subs(), m_update_subs()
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
}

bool WebServer::attach(int devnum)
{
  if (m_api == nullptr)
  {
    m_api = ugd::api;
  }

  m_ugd_handle = m_api->device_attach(devnum, &m_client, ugd::httpgd_client_id, this);

  return m_ugd_handle != nullptr;
}

std::string WebServer::status_info()
{
  const auto ws_count = m_update_subs.size();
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
  m_app.wait_for_server_start();
  return m_app.port();
}

void WebServer::device_start()
{
  m_server_thread = std::thread(&WebServer::run, this);
  // Report bind failures from hgd() instead of returning a dead server.
  m_running = wait_for_start();
}

void WebServer::setup()
{
  auto& cors = m_app.get_middleware<crow::CORSHandler>();
  if (m_conf.cors)
  {
    cors.global().headers("Access-Control-Allow-Origin", "*");
  }
  else
  {
    // CORSHandler sends "*" headers by default
    cors.global().ignore();
  }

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
              const auto state = m_api->device_state(m_ugd_handle);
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
              find_handle = m_api->device_plots_find(m_ugd_handle, p_index.value_or(0),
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

  CROW_ROUTE(m_app, "/plot")
      .CROW_MIDDLEWARES(m_app, TokenGuard)(
          [&](const crow::request& req)
          {
            DeviceCall call(*this);
            if (!call)
            {
              return crow::response(crow::status::SERVICE_UNAVAILABLE);
            }
            const char* q_width = req.url_params.get("width");
            const char* q_height = req.url_params.get("height");
            const char* q_zoom = req.url_params.get("zoom");
            const auto p_width = param_to<int>(q_width);
            const auto p_height = param_to<int>(q_height);
            const auto p_zoom = param_to<double>(q_zoom);
            const auto valid_size = [](const std::experimental::optional<int>& v)
            {
              return v && *v >= 1 && *v <= PLOT_SIZE_MAX;
            };
            if ((q_width && !valid_size(p_width)) ||
                (q_height && !valid_size(p_height)) ||
                (q_zoom && !(p_zoom && std::isfinite(*p_zoom) &&
                             *p_zoom >= PLOT_ZOOM_MIN && *p_zoom <= PLOT_ZOOM_MAX)))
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
            const auto p_found = req_find_id(m_api, m_ugd_handle, req);
            // No id or index selects the last plot; a given one must match
            if (!p_found && (req.url_params.get("id") || req.url_params.get("index")))
            {
              return crow::response(crow::status::NOT_FOUND);
            }
            const auto p_id = p_found.value_or(-1);
            const auto p_renderer =
                param_to<std::string>(req.url_params.get("renderer")).value_or("svg");
            const auto p_download = param_to<const char*>(req.url_params.get("download"));
            if (m_api)
            {
              unigd_renderer_info rinfo;
              auto rinfo_handle = m_api->renderers_find(p_renderer.c_str(), &rinfo);

              if (!rinfo_handle)
              {
                return crow::response(crow::status::NOT_FOUND);
              }

              unigd_render_access render;
              auto render_handle = m_api->device_render_create(
                  m_ugd_handle, p_renderer.c_str(), p_id, {width, height, zoom}, &render);

              if (!render_handle)
              {
                m_api->device_render_destroy(render_handle);
                m_api->renderers_find_destroy(rinfo_handle);
                return crow::response(crow::status::NOT_FOUND);
              }

              auto res = crow::response(plot_return(rinfo, std::move(render)));
              m_api->device_render_destroy(render_handle);
              m_api->renderers_find_destroy(rinfo_handle);

              if (p_download)
              {
                res.add_header("Content-Disposition", content_disposition(*p_download));
              }
              return res;
            }

            return crow::response(crow::status::NOT_FOUND);
          });

  CROW_ROUTE(m_app, "/info")
      .CROW_MIDDLEWARES(m_app, TokenGuard)(
          [&]()
          {
            return crow::json::wvalue({{"id", m_conf.id},
                                       {"version", "httpgd " HTTPGD_VERSION},
                                       {"unigd", m_api ? m_api->info() : ""}});
          });

  CROW_ROUTE(m_app, "/remove")
      .CROW_MIDDLEWARES(m_app, TokenGuard)(
          [&](const crow::request& req)
          {
            DeviceCall call(*this);
            if (!call)
            {
              return crow::response(crow::status::SERVICE_UNAVAILABLE);
            }
            const auto p_id = req_find_id(m_api, m_ugd_handle, req);
            if (!p_id)
            {
              return crow::response(crow::status::NOT_FOUND);
            }
            if (m_api)
            {
              if (m_api->device_plots_remove(m_ugd_handle, *p_id))
              {
                const auto state = m_api->device_state(m_ugd_handle);
                return crow::response(state_json(state));
              }
            }
            return crow::response(crow::status::NOT_FOUND);
          });

  CROW_ROUTE(m_app, "/clear")
      .CROW_MIDDLEWARES(m_app, TokenGuard)(
          [&]()
          {
            DeviceCall call(*this);
            if (!call)
            {
              return crow::response(crow::status::SERVICE_UNAVAILABLE);
            }
            if (!m_api)
            {
              return crow::response(crow::status::INTERNAL_SERVER_ERROR);
            }
            if (m_api->device_plots_clear(m_ugd_handle))
            {
              const auto state = m_api->device_state(m_ugd_handle);
              return crow::response(state_json(state));
            }
            return crow::response(crow::status::NOT_FOUND);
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
  // Use a fixed thread count instead of hardware_concurrency() to avoid
  // spawning excessive threads on high-core-count machines. Bump to 4 if
  // concurrent requests (e.g. sidebar thumbnails) become a bottleneck.
  m_app.bindaddr(m_conf.host).port(m_conf.port).concurrency(2);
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

bool WebServer::running() const
{
  return m_running;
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

void WebServer::stop_server()
{
  m_closing = true;
  // stop() is a no-op before the server exists, so wait until it is up or failed.
  while (!m_server_done)
  {
    if (m_app.wait_for_server_start(std::chrono::milliseconds(50)) ==
        std::cv_status::no_timeout)
    {
      m_app.stop();
      return;
    }
  }
}

WebServer::DeviceCall::DeviceCall(WebServer& t_server) : m_server(t_server)
{
  // Count first, then check: device_close() sets the flag, then reads the count.
  ++m_server.m_device_calls;
  m_ok = !m_server.m_closing;
}

WebServer::DeviceCall::~DeviceCall()
{
  --m_server.m_device_calls;
}

void WebServer::device_close()
{
  release_deferred_handles();
  stop_server();

  // Handlers in flight finish on their own, except one that waits for the R
  // thread (busy right here) in a unigd version that keeps waiting while the
  // device closes.
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(1);
  while (m_device_calls > 0 && std::chrono::steady_clock::now() < deadline)
  {
    std::this_thread::sleep_for(std::chrono::milliseconds(5));
  }

  if (m_device_calls == 0)
  {
    if (m_server_thread.joinable())
    {
      m_server_thread.join();
    }
    if (m_api && m_ugd_handle)
    {
      m_api->device_destroy(m_ugd_handle);
    }
    delete this;  // attention!
    return;
  }

  // Joining now would deadlock: join once the R thread has served the handler.
  // The handle keeps the unigd device alive until then and is destroyed on
  // the R thread later.
  std::thread(
      [this]()
      {
        if (m_server_thread.joinable())
        {
          m_server_thread.join();
        }
        if (m_api && m_ugd_handle)
        {
          std::lock_guard<std::mutex> _(deferred_mutex());
          deferred_handles().emplace_back(m_api, m_ugd_handle);
        }
        delete this;
      })
      .detach();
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
  const auto state = m_api->device_state(m_ugd_handle);
  broadcast_state(state);
}

}  // namespace web
}  // namespace httpgd
