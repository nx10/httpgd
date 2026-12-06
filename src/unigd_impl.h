#pragma once

#include "unigd_api_v1.h"

namespace httpgd
{
namespace ugd
{
extern unigd_api_v1* api;
extern UNIGD_CLIENT_ID httpgd_client_id;
// unigd_api_v1_revision() of the installed unigd. Guards against a
// mismatched unigd build that lacks device_plot_stats.
extern int api_revision;
}  // namespace ugd

}  // namespace httpgd
