#ifndef __UNIGD_HTTPGD_AUTO_H__
#define __UNIGD_HTTPGD_AUTO_H__

#include <cstddef>
#include <map>
#include <mutex>
#include <tuple>

#include "unigd_api_v1.h"

// renderer=auto: SVG or PNG per plot, by what the plot draws and the pixels
// it is shown at. Measured in the browser (Chrome, Firefox, WebKit) against
// unigd's render times: SVG costs per element, PNG per pixel, and above a
// count of elements that grows with the pixels PNG is faster to show.

namespace httpgd
{
namespace autorender
{
// Weights of the element count M: per element type, relative to a marker.
constexpr double W_MARKER = 1;
constexpr double W_RECT = 1;
constexpr double W_SEGMENT = 1;
constexpr double W_PATH = 1;  // polyline, polygon, path, stroked/filled path
constexpr double W_TEXT = 3;
constexpr double W_VERTEX = 1.0 / 100;
// Not measured: a glyph run counts as a path and its outline points as
// vertices, a raster (also a bitmap glyph) as a path. Group uses count
// nothing.
constexpr double W_GLYPH_RUN = W_PATH;
constexpr double W_GLYPH_POINT = W_VERTEX;
constexpr double W_RASTER = W_PATH;

// PNG from M >= N_BASE + N_PER_MPX * device megapixels; back to SVG only
// below DOWN times that, so a plot that R draws on does not flip back and
// forth.
constexpr double N_BASE = 2000;
constexpr double N_PER_MPX = 2000;
constexpr double DOWN = 0.5;

inline double element_count(const unigd_plot_stats& t_stats)
{
  return W_MARKER * t_stats.markers + W_RECT * t_stats.rects +
         W_SEGMENT * t_stats.segments + W_PATH * t_stats.paths + W_TEXT * t_stats.texts +
         W_VERTEX * t_stats.vertices + W_GLYPH_RUN * t_stats.glyph_runs +
         W_GLYPH_POINT * t_stats.glyph_points + W_RASTER * t_stats.rasters;
}

// Whether to send PNG for t_count elements shown at t_pixels device pixels,
// after t_was_png.
inline bool use_png(double t_count, double t_pixels, bool t_was_png)
{
  const double up = N_BASE + N_PER_MPX * t_pixels / 1e6;
  return t_count >= (t_was_png ? DOWN * up : up);
}

// The last choice per plot ID and requested width and height (-1 for the
// stored size). Thread safe.
class Choices
{
 public:
  using Key = std::tuple<UNIGD_PLOT_ID, int, int>;

  // Applies use_png() with the last choice for t_key and keeps the result.
  bool choose(const Key& t_key, double t_count, double t_pixels)
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    if (m_png.size() >= MAX_ENTRIES && m_png.find(t_key) == m_png.end())
    {
      // Removed plots and old sizes leave their entries: start over.
      m_png.clear();
    }
    bool& png = m_png[t_key];
    png = use_png(t_count, t_pixels, png);
    return png;
  }

  void remove(UNIGD_PLOT_ID t_id)
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    std::erase_if(
        m_png, [&](const auto& t_entry) { return std::get<0>(t_entry.first) == t_id; });
  }

  void clear()
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_png.clear();
  }

 private:
  static constexpr std::size_t MAX_ENTRIES = 1024;
  std::mutex m_mutex;
  std::map<Key, bool> m_png;
};
}  // namespace autorender
}  // namespace httpgd

#endif /* __UNIGD_HTTPGD_AUTO_H__ */
