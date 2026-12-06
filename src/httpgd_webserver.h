#ifndef __UNIGD_HTTPGD_WEBSERVER_H__
#define __UNIGD_HTTPGD_WEBSERVER_H__

#include <atomic>
#include <condition_variable>
#include <deque>
#include <functional>
#include <list>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_set>
#include <vector>

#include <crow.h>
#include <crow/middlewares/cors.h>

#include "httpgd_auto.h"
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
  std::string web_fonts_css;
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

  // Threads for requests that may wait for R's main thread.
  static constexpr std::size_t R_TASK_THREADS = 4;
  static constexpr std::size_t R_TASKS_QUEUED_MAX = 16;

  class TaskPool
  {
   public:
    TaskPool(std::size_t t_threads, std::size_t t_max_queued);
    // Runs the queued tasks, then joins.
    ~TaskPool();
    TaskPool(const TaskPool&) = delete;
    TaskPool& operator=(const TaskPool&) = delete;

    // False if the queue is full.
    bool post(std::function<void()> t_task);

   private:
    std::size_t m_max_queued;
    std::mutex m_mutex;
    std::condition_variable m_cv;
    std::deque<std::function<void()>> m_tasks;
    bool m_stop{false};
    std::vector<std::thread> m_threads;

    void work();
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
  // unigd >= 0.2.0.9005 (DESCRIPTION), so API revision 2 with the *_wait
  // calls and device_plot_stats: R does not load httpgd with an older unigd.
  unigd_api_v1* m_api = nullptr;
  // renderer=auto: unigd has device_plot_stats and a png renderer.
  bool m_auto_png = false;
  autorender::Choices m_auto;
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

  // A response completed after its handler returned (defer()). Completed
  // once, on its connection's IO thread.
  struct PendingResponse
  {
    asio::io_context* ioc{nullptr};
    crow::response* res{nullptr};
    bool done{false};  // IO thread only
  };

  std::list<std::shared_ptr<PendingResponse>> m_pending;  // m_mtx_calls

  // Deferred responses that Crow is still writing. Shared with the response
  // tokens, which may outlive this object.
  struct Writing
  {
    std::mutex mutex;
    std::condition_variable cv;
    int count{0};
  };

  std::shared_ptr<Writing> m_writing{std::make_shared<Writing>()};
  std::mutex m_mtx_start_error;
  std::string m_start_error;
  // Last member: joined before anything its tasks use is destroyed.
  TaskPool m_r_tasks{R_TASK_THREADS, R_TASKS_QUEUED_MAX};

  crow::json::wvalue state_json(const unigd_device_state& state);
  // t_wait 0: never waits for R; *t_busy is set if R is needed. With
  // t_stored_size, renders the stored size (503 for exports).
  crow::response plot_response(UNIGD_HANDLE t_handle, const crow::query_string& t_params,
                               uint32_t t_wait, bool t_stored_size, bool* t_busy);
  // The renderer for renderer=auto: png, or svg (t_inline: svgp).
  const char* auto_renderer(UNIGD_HANDLE t_handle, UNIGD_PLOT_ID t_id, double t_width,
                            double t_height, double t_zoom, bool t_inline);
  crow::response remove_response(UNIGD_HANDLE t_handle,
                                 const crow::query_string& t_params);
  crow::response clear_response(UNIGD_HANDLE t_handle);
  // Runs t_fun on m_r_tasks and completes t_res with its result. False (t_res
  // untouched) if too many tasks are queued.
  bool defer(const crow::request& t_req, crow::response& t_res,
             std::function<crow::response()> t_fun);
  // IO thread of t_pending only.
  void complete_pending(const std::shared_ptr<PendingResponse>& t_pending,
                        crow::response t_result);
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
