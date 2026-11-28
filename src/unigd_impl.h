#ifndef __UNIGD_UNIGD_IMPL_H__
#define __UNIGD_UNIGD_IMPL_H__

#include "unigd_api_v1.h"

namespace httpgd
{
namespace ugd
{
extern unigd_api_v1* api;
extern UNIGD_CLIENT_ID httpgd_client_id;
// unigd_api_v1_revision() of the installed unigd.
extern int api_revision;
}  // namespace ugd

}  // namespace httpgd

#endif /* __UNIGD_UNIGD_IMPL_H__ */
