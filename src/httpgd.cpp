
#include <cpp11/as.hpp>
#include <cpp11/data_frame.hpp>
#include <cpp11/function.hpp>
#include <cpp11/integers.hpp>
#include <cpp11/list.hpp>
#include <cpp11/logicals.hpp>
#include <cpp11/raws.hpp>
#include <cpp11/strings.hpp>
#include <fmt/format.h>

// #include <R_ext/GraphicsEngine.h>

#include <chrono>
#include <string>
#include <thread>
#include <vector>

#include "httpgd_rng.h"
#include "httpgd_version.h"
#include "httpgd_webserver.h"
#include "unigd_impl.h"

[[cpp11::register]] bool httpgd_(int devnum, std::string host, int port, bool cors,
                                 std::string token, bool silent, std::string wwwpath,
                                 std::string title, std::string web_fonts_css)
{
  // wwwpath must be determined in R, because devtools overrides system.path
  // with a shim which results in an empty string *sometimes*.

  if (port < 0 || port > 65535)
  {
    cpp11::stop("Invalid port: %d.", port);
  }

  bool recording = true;
  bool use_token = token.length();

  const httpgd::web::HttpgdServerConfig conf{host,      port,         wwwpath,
                                             cors,      use_token,    token,
                                             recording, silent,       httpgd::rng::uuid(),
                                             title,     web_fonts_css};

  if (httpgd::ugd::api == nullptr)
  {
    cpp11::stop("unigd not initialized.");
  }
  // Already attached: do not open a second listener.
  if (httpgd::ugd::api->device_get(devnum, httpgd::ugd::httpgd_client_id) != nullptr)
  {
    return false;
  }

  auto* server = new httpgd::web::WebServer(conf);
  // Start before attaching: a failed start leaves the device without client,
  // so hgd_attach() can be retried.
  if (!server->start())
  {
    const auto msg = fmt::format("Failed to start server on {}:{}: {}", host, port,
                                 server->start_error());
    if (server->shutdown())
    {
      delete server;
    }
    cpp11::stop("%s", msg.c_str());
  }
  if (!server->attach(devnum))
  {
    if (server->shutdown())
    {
      delete server;
    }
    return false;
  }
  return true;
}

[[cpp11::register]] cpp11::list httpgd_details_(int devnum)
{
  if (httpgd::ugd::api == nullptr)
  {
    cpp11::stop("unigd not initialized.");
  }
  auto* client = httpgd::ugd::api->device_get(devnum, httpgd::ugd::httpgd_client_id);
  if (!client)
  {
    cpp11::stop("Device is not a unigd device with attached httpgd client.");
  }

  auto* server = static_cast<httpgd::web::WebServer*>(client);
  const auto svr_config = server->get_config();
  const auto title = server->title();

  using namespace cpp11::literals;
  return cpp11::writable::list{
      "host"_nm = svr_config.host.c_str(), "port"_nm = server->port(),
      "token"_nm = svr_config.token.c_str(), "status"_nm = server->status_info(),
      "title"_nm = title.c_str()};
  return cpp11::writable::list{};
}

[[cpp11::register]] bool httpgd_title_(int devnum, std::string title)
{
  if (httpgd::ugd::api == nullptr)
  {
    cpp11::stop("unigd not initialized.");
  }
  auto* client = httpgd::ugd::api->device_get(devnum, httpgd::ugd::httpgd_client_id);
  if (!client)
  {
    cpp11::stop("Device is not a unigd device with attached httpgd client.");
  }

  static_cast<httpgd::web::WebServer*>(client)->set_title(title);
  return true;
}

[[cpp11::register]] std::string httpgd_random_token_(int len)
{
  if (len < 0)
  {
    cpp11::stop("Length needs to be 0 or higher.");
  }
  return httpgd::rng::token(len);
}

// Tests only: keeps R busy in C code that processes no events.
[[cpp11::register]] void httpgd_test_block_(int ms)
{
  std::this_thread::sleep_for(std::chrono::milliseconds(ms));
}
