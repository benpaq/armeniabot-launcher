#pragma once
#include "online_json.h"
#include <map>

namespace mkdd::online {
Json room_request(const Json& request); // bounded loopback HTTP, call off the guest thread
std::map<std::string,std::string> launch_environment(const Json& response,const std::string& build);
std::string executable_build();
void enter_race(const Json& response); // fresh process handoff at the room start boundary
void finish_event(const Json& ranking);
void return_to_room();
void race_ui_tick(bool fast_status=false);
void recover_room_disconnect();
// Something ended the event early (the games drifted apart, someone quit the cup): the
// host ends it and everyone goes back to the room together. Returns only if that failed.
void abandon_event(const char* why);
#if defined(__EMSCRIPTEN__) || defined(GCN_PAGE_HOST)
// The browser has no threads for std::async: a room request the page sends while the game
// keeps running. get() returns the reply or throws its error, like the future it replaces.
class RoomFuture {
    int id_=0;std::string op_;bool done_=false;Json value_;std::string error_;
public:
    RoomFuture()=default;
    explicit RoomFuture(const Json& request);
    bool valid()const{return id_!=0;}
    bool ready();          // polls the page; never waits
    Json get();            // waits (suspending the game's stack) if not ready yet
};
#endif
}
