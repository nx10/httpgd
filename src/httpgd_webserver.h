#ifndef __UNIGD_HTTPGD_WEBSERVER_H__
#define __UNIGD_HTTPGD_WEBSERVER_H__

#include <atomic>
#include <condition_variable>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_set>

#include <crow.h>
#include <crow/middlewares/cors.h>

#include "unigd_impl.h"

namespace httpgd
{
namespace web
{
struct HttpgdServerConfig
{
  std::string host;
  int port;
  std::string wwwpath;
  bool cors;
  bool use_token;
  std::string token;
  bool record_history;
  bool silent;
  std::string id;
  std::string title;
};

class HttpgdLogHandler : public crow::ILogHandler
{
 public:
  void log(std::string message, crow::LogLevel level) override;

 private:
  static std::string timestamp();
};

class WebServer
{
  struct TokenGuard : crow::ILocalMiddleware
  {
    TokenGuard() = default;

    struct context
    {
    };

    void before_handle(crow::request& req, crow::response& res, context& ctx);

    void after_handle(crow::request& req, crow::response& res, context& ctx);

    bool m_use_token = false;
    std::string m_token;
    bool valid(const crow::request& req) const;
  };

  // Marks a handler that uses the device. False (handler returns 503) before
  // the device is attached and once it is closing.
  class DeviceCall
  {
   public:
    explicit DeviceCall(WebServer& t_server);
    ~DeviceCall();
    DeviceCall(const DeviceCall&) = delete;
    DeviceCall& operator=(const DeviceCall&) = delete;

    explicit operator bool() const { return m_ok; }

    UNIGD_HANDLE handle() const { return m_handle; }

   private:
    WebServer& m_server;
    UNIGD_HANDLE m_handle;
    bool m_ok;
  };

 public:
  WebServer(const HttpgdServerConfig& t_config);

  // Starts the server and waits until it listens or failed.
  bool start();
  std::string start_error();
  // Attach to a unigd device after start(). On success the device owns this
  // object and deletes it on close.
  bool attach(int devnum);
  // Stops a server that was never attached. False if the server thread had to
  // be left running; the object must then be leaked, not deleted.
  bool shutdown();

  void device_start();
  void device_close();
  void device_state_change();

  std::string status_info();
  const HttpgdServerConfig& get_config();

  unsigned short port();
  void broadcast_state(const unigd_device_state& state);

  void set_title(const std::string& t_title);
  std::string title();

 private:
  unigd_api_v1* m_api = nullptr;
  // Set after device_attach() returns; handlers may run before that.
  std::atomic<UNIGD_HANDLE> m_ugd_handle{nullptr};
  unigd_graphics_client m_client;

  HttpgdServerConfig m_conf;
  crow::App<crow::CORSHandler, TokenGuard> m_app;
  std::mutex m_mtx_update_subs;
  std::unordered_set<crow::websocket::connection*> m_update_subs;
  std::mutex m_mtx_title;
  std::thread m_server_thread;
  bool m_running = false;
  std::atomic<bool> m_server_done{false};
  std::atomic<bool> m_closing{false};
  std::mutex m_mtx_calls;
  std::condition_variable m_cv_calls;
  int m_device_calls = 0;
  std::mutex m_mtx_start_error;
  std::string m_start_error;

  crow::json::wvalue state_json(const unigd_device_state& state);
  void setup();
  void run();
  bool wait_for_start();
  bool stop_server();
  void abandon();
  void set_start_error(const std::string& t_error);
};
}  // namespace web
}  // namespace httpgd

#endif /* __UNIGD_HTTPGD_WEBSERVER_H__ */
