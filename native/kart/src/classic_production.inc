// Production layers derived from the approved, authored Classic Blue concepts.
// Coordinates remain in the native 608x448 canvas; its viewport is 16:9.
std::string classic_path(const char* name) {
    const char* root=getenv("MKDD_MENU_ART");
    return std::string(root?root:"assets/classic")+"/"+name;
}
std::vector<uint32_t> classic_allocations;
uint32_t classic_backdrop=0,classic_driver=0;
std::string classic_loaded;
uint32_t classic_allocate(CPU* c,unsigned bytes) {
    const CPU saved=*c;c->r[3]=bytes+31;fn_800155A8(c);
    const auto raw=c->r[3],result=raw?(raw+31)&~31u:0;*c=saved;
    if(valid(result,bytes))classic_allocations.push_back(raw);
    return valid(result,bytes)?result:0;
}
std::vector<uint32_t> classic_external;
uint32_t classic_host_image(CPU* c,uint32_t resource,unsigned width,unsigned height,std::vector<uint32_t> pixels) {
    if(!resource)resource=classic_allocate(c,96);
    if(!resource)return 0;
    // A tiny native descriptor retains J2D UVs; full-resolution pixels are owned
    // by the host renderer and do not consume the console's 24 MB scene heap.
    memset(mem_ptr(resource),0,96);gcn_dirty_host(mem_ptr(resource),96);mem_w8(resource,6);mem_w8(resource+1,2);
    mem_w16(resource+2,4);mem_w16(resource+4,4);mem_w8(resource+20,1);mem_w8(resource+21,1);mem_w8(resource+24,1);mem_w32(resource+28,32);
    memset(mem_ptr(resource+32),255,64);gcn_dirty_host(mem_ptr(resource+32),64);
    if(!gx::texture_set_external(resource+32,4,4,width,height,std::move(pixels)))return 0;
    if(std::find(classic_external.begin(),classic_external.end(),resource+32)==classic_external.end())classic_external.push_back(resource+32);
    return resource;
}
// Discord profile pictures for the lobby. In the browser the page fetches the picture
// from the bot when asked (Module.kartAvatar) and writes /avatars/<Discord id>.rgba:
// "RGA1", width 64, height 64 (u32 each), then 64x64 RGBA bytes.
#ifdef __EMSCRIPTEN__
EM_JS(void, mkdd_avatar_wanted, (const char* id), { if (Module.kartAvatar) Module.kartAvatar(UTF8ToString(id)); });
#define CLASSIC_AVATAR_DIR std::string("/avatars/")
#elif defined(GCN_PAGE_HOST)
// the armeniabot PC app's build: the page in the app's window fetches it (page_host.cpp)
#include "web/web.h"
static void mkdd_avatar_wanted(const char* id) { page_host_hook("kartAvatar", id); }
#define CLASSIC_AVATAR_DIR page_host_dir("avatars")
#endif
std::map<std::string,uint32_t> classic_avatars;
// Animated pictures: one host image per frame (each uploaded once), and their times.
struct ClassicFrames { std::vector<uint32_t> images,ms; };
std::map<std::string,ClassicFrames> classic_avatar_frames;
std::map<std::string,unsigned> classic_avatar_wait;
uint32_t classic_avatar(CPU* c,const std::string& id) {
#if defined(__EMSCRIPTEN__) || defined(GCN_PAGE_HOST)
    if(id.empty() || id.size()>25 || id.find_first_not_of("0123456789")!=std::string::npos)return 0;
    if(const auto anim=classic_avatar_frames.find(id);anim!=classic_avatar_frames.end())return anim->second.images[mkdd::avatar_frame_now(anim->second.ms)];
    const auto known=classic_avatars.find(id);if(known!=classic_avatars.end())return known->second;
    auto& wait=classic_avatar_wait[id];
    if(wait==0)mkdd_avatar_wanted(id.c_str());
    if(wait++%30)return 0;                              // look for it twice a second
    std::ifstream file(CLASSIC_AVATAR_DIR+id+".rgba",std::ios::binary);uint32_t header[3]{};file.read((char*)header,sizeof(header));
    if(file && header[0]==0x31414752 && header[1]==64 && header[2]==64) {
        std::vector<uint32_t> pixels(64*64);file.read((char*)pixels.data(),pixels.size()*4);
        if(file) {
            std::vector<std::vector<uint32_t>> frames;ClassicFrames anim;
            if(mkdd::avatar_frames(id,frames,anim.ms)) {
                for(auto& f:frames)if(const auto image=classic_host_image(c,0,64,64,std::move(f)))anim.images.push_back(image);
                if(anim.images.size()==anim.ms.size()){const auto first=anim.images[0];classic_avatar_frames[id]=std::move(anim);return first;}
            }
            return classic_avatars[id]=classic_host_image(c,0,64,64,std::move(pixels));
        }
    }
    if(wait>30*40)classic_avatars[id]=0;                // none after 40 s: keep the silhouette
    return 0;
#else
    (void)c;(void)id;return 0;
#endif
}
uint32_t classic_texture(CPU* c,const char* name,bool background=false) {
    auto& resource=background?classic_backdrop:classic_driver;
    if(resource && (!background || classic_loaded==name))return resource;
    const auto filename=std::string(name);const auto hd=filename.substr(0,filename.find_last_of('.'))+".rgba";
    std::ifstream full(classic_path(hd.c_str()),std::ios::binary);
    uint32_t header[3]{};full.read((char*)header,sizeof(header));
    if(full && header[0]==0x31414752 && header[1]>0 && header[1]<=8192 && header[2]>0 && header[2]<=8192){
        std::vector<uint32_t> pixels(size_t(header[1])*header[2]);full.read((char*)pixels.data(),pixels.size()*4);
        if(full && full.peek()==EOF){resource=classic_host_image(c,resource,header[1],header[2],std::move(pixels));if(resource){if(background)classic_loaded=name;return resource;}}
    }
    // Missing high-resolution assets still have a usable, bounded fallback.
    std::ifstream file(classic_path(name),std::ios::binary);
    std::vector<char> bytes((std::istreambuf_iterator<char>(file)),{});
    const unsigned expected=32+(background?1024*576:128*128)*4;
    if(bytes.size()!=expected || bytes[0]!=6)return 0;
    const unsigned width=background?1024:128,height=background?576:128;
    auto pixels=gx::texture_decode_rgba((const uint8_t*)bytes.data()+32,bytes.size()-32,6,width,height);
    resource=classic_host_image(c,resource,width,height,std::move(pixels));if(background && resource)classic_loaded=name;
    return resource;
}
struct ClassicFont {uint32_t glyph[95]{};float advance[95]{};bool attempted=false;} classic_font;
void classic_release(CPU* c) {
    display_set_ui_render_width(0);
    // Menu artwork must leave the guest scene heap before the retail selection
    // and race scenes reserve their own memory. Keep no guest pointers across it.
    const CPU saved=*c;
    for(auto address:classic_external)gx::texture_remove_external(address);classic_external.clear();
    for(auto raw:classic_allocations){c->r[3]=raw;fn_800157A8(c);}
    classic_allocations.clear();classic_backdrop=classic_driver=0;classic_loaded.clear();classic_font={};
    classic_avatars.clear();classic_avatar_wait.clear();classic_avatar_frames.clear();
    *c=saved;
}
bool classic_font_load(CPU* c) {
    if(classic_font.attempted)return classic_font.glyph[0]!=0;
    classic_font.attempted=true;
    std::ifstream hd(classic_path("racing-font-hd.bin"),std::ios::binary);uint32_t meta[4]{};hd.read((char*)meta,sizeof(meta));
    if(hd && meta[0]==0x32464e54 && meta[1]==95 && meta[2]==192 && meta[3]==240){
        for(unsigned i=0;i<95;++i){std::vector<uint32_t> pixels(meta[2]*meta[3]);hd.read((char*)&classic_font.advance[i],4);hd.read((char*)pixels.data(),pixels.size()*4);if(!hd)return false;
            classic_font.glyph[i]=classic_host_image(c,0,meta[2],meta[3],std::move(pixels));if(!classic_font.glyph[i])return false;}
        return true;
    }
    std::ifstream file(classic_path("racing-font.bin"),std::ios::binary);
    uint32_t header[5]{};file.read((char*)header,sizeof(header));
    if(!file || header[0]!=0x31464e54 || header[1]!=32 || header[2]!=95 || header[3]!=64 || header[4]!=80)return false;
    constexpr unsigned bytes=32+64*80*4;
    const auto base=classic_allocate(c,95*bytes);if(!base)return false;
    for(unsigned i=0;i<95;++i){file.read((char*)&classic_font.advance[i],4);file.read((char*)mem_ptr(base+i*bytes),bytes);gcn_dirty_host(mem_ptr(base+i*bytes),bytes);if(!file)return false;classic_font.glyph[i]=base+i*bytes;}
    return true;
}
float classic_text_width(const std::string& s,float size) {
    float width=0;for(unsigned char ch:s)if(ch>=32 && ch<127)width+=classic_font.advance[ch-32]*size/80.f;
    return width;
}
void racing_text(CPU* c,const std::string& s,float x,float y,float size,uint32_t color=0xffffffff,bool centered=false,bool outline=false) {
    if(!classic_font_load(c)){text(c,s.c_str(),x,y,size,color);return;}
    if(centered)x-=classic_text_width(s,size)*.5f;
    for(unsigned char ch:s)if(ch>=32 && ch<127) {
        const auto glyph=classic_font.glyph[ch-32];const float w=size*.8f,h=size*4/3;
        if(ch!=' '){
            if(outline)for(int dy=-1;dy<=1;++dy)for(int dx=-1;dx<=1;++dx)if(dx || dy)native_picture(c,glyph,x+dx*.65f,y+dy*.85f,w,h,0x071333ff,true);
            native_picture(c,glyph,x,y,w,h,color,true);
        }
        x+=classic_font.advance[ch-32]*size/80;
    }
}
void smooth_panel(CPU* c,float x,float y,float w,float h,float r,uint32_t color) {
    float points[40][2];for(unsigned i=0;i<40;++i){unsigned corner=i/10;const float a=(-1.5707963f+corner*1.5707963f)+(i%10)*1.5707963f/9;
        points[i][0]=x+(corner<2?w-r:r)+std::cos(a)*r;points[i][1]=y+(corner==0 || corner==3?r:h-r)+std::sin(a)*r;}
    flat_polygon(c,points,40,color);
}
void shine_panel(CPU* c,float x,float y,float w,float h,bool red=false) {
    smooth_panel(c,x,y+2,w,h,6,0x031133aa);smooth_panel(c,x,y,w,h,6,red?0xffc3a3ff:0xa3d4ffff);
    smooth_panel(c,x+1,y+1,w-2,h-2,5,red?0x7b071aff:0x09325dff);
    const float r=4,inside=h-4;
    for(unsigned row=0;row<30;++row){const float t=row/29.f,top=y+2+row*inside/30,mid=(row+.5f)*inside/30;
        const float edge=std::max(0.f,r-std::min(mid,inside-mid));const float inset=r-std::sqrt(std::max(0.f,r*r-edge*edge));
        const uint32_t from=red?(t<.42f?0xff7274ff:0xd21429ff):(t<.42f?0x369bf2ff:0x1455abff);
        const uint32_t to=red?(t<.42f?0xf02032ff:0x850014ff):(t<.42f?0x1064ceff:0x05235aff);
        const float u=t<.42f?t/.42f:(t-.42f)/.58f;uint32_t color=255;
        for(int shift:{24,16,8})color|=(uint32_t)(((from>>shift)&255)*(1-u)+((to>>shift)&255)*u)<<shift;
        box(c,x+2+inset,top,w-4-inset*2,inside/30+.1f,color);
    }
}
void classic_outline(CPU*,float,float,float,float,float slant=0);
bool classic_focused(int action){return online_focus==action;}
void classic_button(CPU* c,const char* value,float x,float y,float w,float h,int action,bool red=false) {
    shine_panel(c,x,y,w,h,red);if(classic_focused(action)){smooth_panel(c,x+2,y+2,w-4,h-4,4,0xffe27435);classic_outline(c,x,y,w,h);}
    classic_font_load(c);const float size=std::min(h*.66f,(w-12)/std::max(1.f,classic_text_width(value,1)));
    // The font's capitals fill the middle of its 80-pixel cell (rows 21 to 59), whose
    // height is 4/3 of the size, so the cell's middle is the text's middle.
    racing_text(c,value,x+w/2,y+h/2-size*2/3,size,0xfff1bdff,true,true);hit(x,y,w,h,action);
}
void classic_outline(CPU* c,float x,float y,float w,float h,float slant) {
    // A rounded ring leaves the illustrated card visible beneath the glow.
    for(int pass=3;pass>=0;--pass) {
        const float t=pass==0?1.1f:1.5f+pass*1.25f;const uint32_t color=pass==0?0xfff5b3ff:pass==1?0xffd721b0:0xffce2526;
        float p[40][2],normal[40][2];const float r=8;
        for(unsigned i=0;i<40;++i){const unsigned corner=i/10;const float a=(-1.5707963f+corner*1.5707963f)+(i%10)*1.5707963f/9;
            const float py=y+(corner==0 || corner==3?r:h-r)+std::sin(a)*r;
            const float px=x+(corner<2?w-slant-r:r)+std::cos(a)*r;
            p[i][0]=px+slant*(1-(py-y)/h);p[i][1]=py;normal[i][0]=std::cos(a)*t*.75f;normal[i][1]=std::sin(a)*t;}
        for(unsigned i=0;i<40;++i){unsigned j=(i+1)%40;
            const float q[4][2]={{p[i][0]-normal[i][0],p[i][1]-normal[i][1]},{p[j][0]-normal[j][0],p[j][1]-normal[j][1]},{p[j][0]+normal[j][0],p[j][1]+normal[j][1]},{p[i][0]+normal[i][0],p[i][1]+normal[i][1]}};flat_polygon(c,q,4,color);}
    }
}
// The browser (online only) lobby says in one line what is going on and what you do next.
std::string classic_member_name(const Json& m) {
    return m.has("display") && !m.at("display").str().empty()?m.at("display").str():m.at("initials").str();
}
void classic_lobby_banner(CPU* c,const Json& room) {
    const auto& members=room.at("members").list();
    unsigned ready=0;bool mine=false;std::string host_name,waiting;unsigned left=0;
    for(const auto& m:members){
        const auto name=classic_member_name(m);
        if(m.at("ready").boolean())++ready;else if(!m.at("you").boolean()){if(left<3)waiting+=(left?", ":"")+name;++left;}
        if(m.at("you").boolean())mine=m.at("ready").boolean();
        if(m.at("host").boolean())host_name=name;
    }
    if(left>3)waiting+=" +"+std::to_string(left-3);
    const unsigned n=(unsigned)members.size();const bool host=room.at("host").boolean();
    std::string line,sub;uint32_t colour=0xffee83ff;
    if(n<2){line="WAITING FOR FRIENDS TO JOIN";sub=getenv("MKDD_ROOM_AUTO")?"THEY JOIN BY OPENING MARIO KART IN THIS ACTIVITY":"SHARE THE ROOM CODE "+room.at("code").str();}
    else if(!mine){line="PRESS START (ENTER) WHEN YOU'RE READY";sub=std::to_string(ready)+" OF "+std::to_string(n)+" PLAYERS READY";colour=0x8dff6aff;}
    else if(ready<n){line="WAITING FOR "+waiting;sub="TO PRESS READY  ("+std::to_string(ready)+" OF "+std::to_string(n)+" READY)";colour=0xffffffff;}
    else if(host){line="EVERYONE IS READY!";sub="PRESS START (ENTER) TO CHOOSE THE MODE";colour=0x8dff6aff;}
    else {line="EVERYONE IS READY!";sub="WAITING FOR "+host_name+" (HOST) TO START";colour=0x8dff6aff;}
    smooth_panel(c,8,50,592,38,7,0x031435e0);
    racing_text(c,line,304,50,std::min(19.f,560/std::max(1.f,classic_text_width(line,1))),colour,true,true);
    racing_text(c,sub,304,72,std::min(10.f,560/std::max(1.f,classic_text_width(sub,1))),0xcfe4ffff,true);
}
void classic_room_info(CPU* c) {
    if(!room_reply.has("room"))return;const auto& room=room_reply.at("room");
    const bool lobby=page==Page::Lobby || page==Page::LeaveConfirm || page==Page::KickConfirm;
    const float x=lobby?411:page==Page::Battle?549:540;
    // online only there is one room per Activity, so its code is not worth showing
    if(!(lobby && online_only())) {
        if(lobby)shine_panel(c,352,9,150,29);
        racing_text(c,"ROOM "+room.at("code").str(),x,lobby?16:24,lobby?13:12,0xffee83ff,true,true);
    }
    if(page!=Page::RoomName)racing_text(c,std::to_string(room.at("members").list().size())+"/"+std::to_string(room.at("capacity").integer(8,16))+" PLAYERS",lobby?556:x,lobby?20:43,lobby?14:12,0xe3f2ffff,true,true);
    if(lobby && online_only()){classic_lobby_banner(c,room);return;}
    if(lobby && room.has("lobby_name")){
        const auto name="ROOM: "+room.at("lobby_name").str();
        racing_text(c,name,12,76,std::min(10.f,265/std::max(1.f,classic_text_width(name,1))),0xffed9aff,false,true);
        if(page==Page::Lobby && room.at("host").boolean())classic_button(c,"EDIT ROOM NAME",285,75,118,19,39);
    }
}
void classic_footer(CPU* c,bool lobby=false) {
    racing_text(c,release_label(),10,432,8,0x9cb9ecff);
    if(lobby && online_only()) {
        // only what matters in a room of friends: ready, leave, and (host) start
        const auto& room=room_reply.at("room");
        bool ready=false,all=room.at("members").list().size()>=2;
        for(const auto& m:room.at("members").list()){if(m.at("you").boolean())ready=m.at("ready").boolean();if(!m.at("ready").boolean())all=false;}
        classic_button(c,ready?"CANCEL READY (X)":"START / ENTER: I'M READY!",9,397,190,32,32,!ready);
        if(room.at("host").boolean()) {
            classic_button(c,"START >",470,397,131,32,33,true);
            if(!all){smooth_panel(c,470,397,131,32,6,0x0b1530c8);racing_text(c,"START: NOT YET",535,413-11*2/3.f,11,0xa9b6ccff,true);}
        }else racing_text(c,"THE HOST STARTS",535,405,12,0xffee9aff,true);
        racing_text(c,lobby_back_hold>0?"KEEP HOLDING...":"HOLD B OR ESC: BACK TO LIBRARY",335,399,12,0xeaf1ffff,true);
        if(lobby_back_hold>0){smooth_panel(c,265,415,140,6,3,0x0a2350ff);smooth_panel(c,265,415,std::max(6.f,140*lobby_back_hold),6,3,0xffe95cff);}racing_text(c,"F1: SETTINGS",335,423,9,0xb9dbffff,true);
        return;
    }
    if(lobby) {
        bool ready=false;for(const auto& member:room_reply.at("room").at("members").list())if(member.at("you").boolean())ready=member.at("ready").boolean();
        classic_button(c,ready?"UNREADY":"READY",9,402,75,24,32);
        classic_button(c,"BACK",90,402,55,24,35);
        const auto& room=room_reply.at("room");
        const bool public_room=room.has("visibility") && room.at("visibility").str()=="public";
        if(room.at("host").boolean()) {
            classic_button(c,"PRIVATE",157,402,70,24,36);
            classic_button(c,"PUBLIC",232,402,70,24,37);
            box(c,public_room?239:164,424,56,2,0xffed9aff);
            classic_button(c,room.at("locked").boolean()?"UNLOCK":"LOCK ROOM",307,402,80,24,38);
        }else racing_text(c,public_room?"PUBLIC ROOM":"PRIVATE ROOM",254,407,12,0xffed9aff,true);
        racing_text(c,"F1: SETTINGS / QUICK JOIN",379,432,8,0xb9dbffff);
        classic_button(c,"EDIT NAME",401,398,78,30,34);
        if(room_reply.at("room").at("host").boolean())classic_button(c,"CHOOSE MODE >",487,397,114,32,33,true);
        else racing_text(c,"WAITING FOR HOST",545,405,12,0xffee9aff,true);
    }else {
        classic_button(c,"BACK",510,407,84,27,-2);
        racing_text(c,"ENTER / A: CONFIRM",296,412,11,0xeaf1ffff);
        racing_text(c,"F1: SETTINGS",429,412,11,0xeaf1ffff);
    }
}
// "X IS JOINING..." / "X JOINED!" / "X LEFT": a little card that drops in at the top of the
// lobby, in the menu's own blue panel. Joining comes from the bot's "arriving" list (a player
// who has just opened Mario Kart in the library), joined from a new face among the room's
// members, left from a face that is gone (or someone on their way who closed it again).
enum LobbyToastKind { kToastJoining,kToastJoined,kToastLeft };
struct LobbyToast { std::string text,discord;LobbyToastKind kind; };
std::vector<LobbyToast> lobby_toasts;
std::chrono::steady_clock::time_point lobby_toast_began;
std::map<std::string,std::pair<std::string,std::string>> lobby_known,lobby_coming;   // by Discord id (or member id) -> name, discord
std::string lobby_news_room;
void lobby_news(const Json& reply) {
    if(!online_only() || !reply.has("room"))return;
    const auto& room=reply.at("room");
    const std::string code=room.at("code").str();
    std::map<std::string,std::pair<std::string,std::string>> members,coming;   // key -> name, discord
    for(const auto& m:room.at("members").list()){
        if(m.at("you").boolean())continue;
        const std::string discord=m.has("discord")?m.at("discord").str():std::string();
        const std::string name=m.has("display") && !m.at("display").str().empty()?m.at("display").str():m.at("initials").str();
        members[discord.empty()?m.at("id").str():discord]={name,discord};
    }
    if(reply.has("arriving"))for(const auto& a:reply.at("arriving").list()){
        const std::string discord=a.at("discord").str();if(discord.empty() || members.count(discord))continue;
        coming[discord]={a.at("name").str(),discord};
    }
    const bool fresh=code!=lobby_news_room;lobby_news_room=code;
    if(!fresh) {
        for(const auto& [key,who]:coming)if(!lobby_coming.count(key) && !lobby_known.count(key))lobby_toasts.push_back({who.first+" IS JOINING...",who.second,kToastJoining});
        for(const auto& [key,who]:members)if(!lobby_known.count(key))lobby_toasts.push_back({who.first+" JOINED!",who.second,kToastJoined});
        for(const auto& [key,who]:lobby_known)if(!members.count(key))lobby_toasts.push_back({who.first+" LEFT",who.second,kToastLeft});
        for(const auto& [key,who]:lobby_coming)if(!coming.count(key) && !members.count(key))lobby_toasts.push_back({who.first+" LEFT",who.second,kToastLeft});
    }else {lobby_toasts.clear();lobby_toast_began={};}
    lobby_known=members;
    lobby_coming=coming;
    if(lobby_toasts.size()>6)lobby_toasts.erase(lobby_toasts.begin(),lobby_toasts.end()-6);
}
void classic_toasts(CPU* c) {
    if(lobby_toasts.empty())return;
    const auto now=std::chrono::steady_clock::now();
    if(lobby_toast_began.time_since_epoch().count()==0)lobby_toast_began=now;
    float t=std::chrono::duration<float>(now-lobby_toast_began).count();
    constexpr float kIn=.25f,kHold=2.6f,kOut=.25f;
    if(t>kIn+kHold+kOut){lobby_toasts.erase(lobby_toasts.begin());lobby_toast_began=now;t=0;if(lobby_toasts.empty()){lobby_toast_began={};return;}}
    const auto& toast=lobby_toasts.front();
    const float drop=t<kIn?t/kIn:t>kIn+kHold?1-(t-kIn-kHold)/kOut:1.f;
    const float ease=1-(1-drop)*(1-drop);
    const float size=std::min(13.f,180/std::max(1.f,classic_text_width(toast.text,1)));
    const float w=classic_text_width(toast.text,size)+64,h=36,x=384-w*.5f,y=-h-4+(h+12)*ease;
    shine_panel(c,x,y,w,h);
    const uint32_t ring=toast.kind==kToastJoined?0x5aff63ff:toast.kind==kToastLeft?0xff5a4aff:0xffe95cff;
    oval(c,x+6,y+4,28,28,ring);
    if(const auto picture=classic_avatar(c,toast.discord))native_picture(c,picture,x+8,y+6,24,24,0xffffffff,true);
    else oval(c,x+8,y+6,24,24,0x0a2350ff);
    racing_text(c,toast.text,x+42,y+h*.5f-size*2/3.f,size,toast.kind==kToastJoined?0xb8ffaeff:toast.kind==kToastLeft?0xffb4a8ff:0xffee83ff,false,true);
}
void classic_lobby(CPU* c) {
    const auto& room=room_reply.at("room");const auto common=mem_r32(c->r[13]-21928);
    const float centers[]={80,222,356,508};
    // Seat centers measured against the approved lobby artwork (608x448 canvas).
    // The illustrated karts are not an exact grid: each row and rider needs its
    // own anchor. Keep avatar placement separate from the nameplate layout.
    constexpr float seats[8][2][2]={
        {{83.1f,142.0f},{83.1f,184.3f}},
        {{225.6f,142.0f},{226.2f,184.7f}},
        {{361.38f,142.0f},{361.31f,185.9f}},
        {{507.53f,143.5f},{507.21f,185.9f}},
        {{83.1f,292.4f},{83.1f,336.8f}},
        {{226.2f,293.2f},{226.2f,336.8f}},
        {{361.70f,293.2f},{361.62f,336.8f}},
        {{507.21f,294.8f},{506.97f,337.9f}}
    };
    const uint32_t colours[]={0xff4242ff,0x46e238ff,0x3894ffff,0xffc838ff,0xb26dffff,0xff79d7ff,0x48efffff,0xff9c38ff};
    for(unsigned kart=0;kart<8;++kart) {
        const float cx=centers[kart%4],y=kart<4?119:272;
        const Json* riders[2]{};for(const auto& m:room.at("members").list()){const auto s=m.at("seat").integer(0,15);if(s==kart)riders[0]=&m;if(s==kart+8)riders[1]=&m;}
        if(online_focus>=0 && online_focus<16 && unsigned(online_focus)%8==kart && (page==Page::Lobby))classic_outline(c,cx-45,y-29,133,136);
        for(unsigned rider=0;rider<2;++rider) {
            if(rider && !riders[0])continue;
            const float sy=y+rider*45,px=cx+24;const unsigned seat=kart+rider*8;
            if(riders[rider]) {
                // the player's Discord picture in a ring of their colour, else the silhouette
                const auto& who=*riders[rider];
                const auto picture=classic_avatar(c,who.has("discord")?who.at("discord").str():std::string());
                const float ax=seats[kart][rider][0],ay=seats[kart][rider][1]-4;
                if(picture){oval(c,ax-22,ay-22,44,44,colours[(kart+rider*2)%8]);native_picture(c,picture,ax-19,ay-19,38,38,0xffffffff,true);}
                else if(const auto driver=classic_texture(c,"driver.gctex"))native_picture(c,driver,seats[kart][rider][0]-23,seats[kart][rider][1]-30.5f,46,61,colours[(kart+rider*2)%8],true);
                const float poly[][2]={{px-4,sy+17},{px+7,sy+7},{px+61,sy+7},{px+58,sy+25},{px+7,sy+25}};
                flat_polygon(c,poly,5,0x07173aff);float p[5][2];for(int i=0;i<5;++i){p[i][0]=poly[i][0];p[i][1]=poly[i][1]-1;}flat_polygon(c,p,5,0xffed9aff);
                oval(c,px+5,sy+11,6,8,0x092d20ff);oval(c,px+6,sy+12,4,5,riders[rider]->at("ready").boolean()?0x62ff24ff:0xa7abb8ff);
                const auto name=riders[rider]->has("display") && !riders[rider]->at("display").str().empty()?riders[rider]->at("display").str():riders[rider]->at("initials").str();const float name_size=std::min(12.f,44/std::max(1.f,classic_text_width(name,1)));
                racing_text(c,name,px+13,sy+7,name_size,0x081a50ff);
                if(online_only()) {
                    const bool ready=who.at("ready").boolean(),you=who.at("you").boolean(),host=who.at("host").boolean();
                    smooth_panel(c,px+3,sy+27,60,13,5,ready?0x1f9c2bff:0x5a2230ff);
                    racing_text(c,ready?"READY":"NOT READY",px+33,sy+27,9,ready?0xd8ffcbff:0xffc4c4ff,true);
                    if(you || host){const std::string tag=you && host?"YOU - HOST":you?"YOU":"HOST";
                        racing_text(c,tag,px+33,sy-6,9,you?0xffee55ff:0xffc56bff,true,true);}
                    if(you)classic_outline(c,ax-24,ay-24,48,48);
                }else {
                if(valid(common,0x190))native_picture(c,mem_r32(common+0x18c),px+22,sy+27,11,14,0xffffffff,true);
                racing_text(c,std::to_string(riders[rider]->at("stars").integer(0,INT64_MAX)),px+35,sy+27,12,0xffe44fff,false,true);
                }
            }else {
                const bool plain=online_only();
                // online only: empty seats stay quiet so the players stand out
                if(plain)smooth_panel(c,px+5,sy+6,58,30,6,0x0a2350b0);
                else {shine_panel(c,px+5,sy+6,58,30);const float triangle[][2]={{px-5,sy+21},{px+7,sy+10},{px+7,sy+32}};flat_polygon(c,triangle,3,0xffed91ff);}
                const uint32_t ink=plain?0xb7cdf0ff:0xffffffff;
                racing_text(c,rider?(plain?"RIDE":"JOIN"):(plain?"DRIVE":"TAKE"),px+34,sy+6,12,ink,true,true);
                racing_text(c,rider?(plain?"ALONG":"BACK"):(plain?"HERE":"WHEEL"),px+34,sy+19,12,ink,true,true);
            }
            if(page==Page::Lobby && classic_focused((int)seat)){smooth_panel(c,px+4,sy+5,60,32,5,0xffe27435);classic_outline(c,px+4,sy+5,60,32);}
            hit(cx-25,sy-4,111,43,seat);
        }
    }
    classic_footer(c,true);
    classic_toasts(c);
}
bool classic_draw(CPU* c) {
    if(page==Page::Rules || page==Page::Kart || page==Page::Title || page==Page::Native)return false;
    const bool lobby=page==Page::Lobby || page==Page::LeaveConfirm || page==Page::KickConfirm;
    const char* filename=lobby?"lobby.gctex":page==Page::HostJoin?"hostjoin.gctex":page==Page::Engine?"engine.gctex":page==Page::Battle?"battle.gctex":"background.gctex";
    const auto bg=classic_texture(c,filename,true);if(!bg)return false;
    display_set_ui_render_width(608);
    native_picture(c,bg,0,0,608,448,0xffffffff,true);classic_room_info(c);
    if(lobby && !room_reply.has("room")) {
        racing_text(c,library_after_leave?"BACK TO THE LIBRARY...":"RESTORING ROOM...",304,218,24,0xffee83ff,true,true);
        desktop_pointer::publish("online-restoring",{});return true;
    }
    if(lobby)classic_lobby(c);
    else if(page==Page::Type) {
        // GRAND PRIX / SINGLE RACE / BATTLE MODE (mode.gctex only has two baked cards)
        shine_panel(c,92,48,424,31);racing_text(c,"CHOOSE GAME MODE",304,49,23,0xfff2bdff,true,true);
        const char* titles[]={"GRAND PRIX","SINGLE RACE","BATTLE MODE"};
        const char* lines[]={"RACE A FULL CUP","ONE COURSE, THEN BACK","COMPETE IN AN ARENA"};
        for(unsigned i=0;i<3;++i){const float x=13+i*196;classic_card(c,x,112,188,206,selection==i);
            if(i==0)classic_trophy(c,x+63,141);
            else if(i==2)classic_balloons(c,x+40,131);
            else {rounded(c,x+58,137,5,78,2,0xc7dcf0ff);
                for(unsigned r=0;r<4;++r)for(unsigned q=0;q<5;++q)rounded(c,x+63+q*14,139+r*12,14,12,0,((r+q)&1)?0x111a2eff:0xf4f7ffff);}
            const float ts=std::min(22.f,170/std::max(1.f,classic_text_width(titles[i],1))),ls=std::min(11.f,170/std::max(1.f,classic_text_width(lines[i],1)));
            racing_text(c,titles[i],x+94,239,ts,0xffe95cff,true,true);racing_text(c,lines[i],x+94,279,ls,0xfff0c4ff,true);
            if(classic_focused((int)i))classic_outline(c,x,112,188,206);hit(x,112,188,206,i);}
        const bool host=!room_reply.has("room") || room_reply.at("room").at("host").boolean();
        if(!host)racing_text(c,"WAITING FOR HOST",304,326,14,0xffe990ff,true,true);
        classic_button(c,"CONTINUE  >",198,343,208,31,38,true);
        classic_footer(c);
    }else if(page==Page::HostJoin) {
        for(unsigned i=0;i<2;++i){const float x=i?308:63,w=i?230:251;if(classic_focused((int)i))classic_outline(c,x,134,w,181,27);hit(x,134,w,181,i);}
        if(page==Page::HostJoin && !online_only()){racing_text(c,"YOUR NAME: "+initials,112,358,18,0xffed9aff,true,true);classic_button(c,"EDIT NAME",221,352,91,29,34);}
        else {hit(198,343,208,35,38);if(classic_focused(38))classic_outline(c,198,343,208,35);if(room_reply.has("room") && !room_reply.at("room").at("host").boolean())racing_text(c,"WAITING FOR HOST",304,322,14,0xffe990ff,true,true);}
        classic_footer(c);
    }else if(page==Page::Engine) {
        const float xs[]={24,157,289,433},widths[]={144,144,154,147};
        for(unsigned i=0;i<4;++i){const float x=xs[i],w=widths[i];if(classic_focused((int)i))classic_outline(c,x,140,w,127,23);hit(x,140,w,127,i);}
        const char* names[]={"50cc","100cc","150cc","MIRROR"};const char* help[]={"RELAXED RACING","CLASSIC RACING","FAST RACING","REVERSED COURSES"};
        racing_text(c,names[std::min(selection,3u)],304,278,32,0xffe54fff,true,true);racing_text(c,help[std::min(selection,3u)],304,312,17,0xffffffff,true,true);
        hit(165,343,280,35,38);if(classic_focused(38))classic_outline(c,165,343,280,35);classic_footer(c);
    }else if(page==Page::Battle) {
        for(unsigned i=0;i<3;++i){const float x=38+i*185;if(classic_focused((int)i))classic_outline(c,x,124,171,190,8);hit(x,124,171,190,i);}
        racing_text(c,"ONE BATTLE, THEN BACK TO YOUR ROOM",202,350,13,0xeaf2ffff,true,true);hit(380,371,212,29,38);if(classic_focused(38))classic_outline(c,380,371,212,29);classic_footer(c);
    }else if(page==Page::Tracks) {
        // SINGLE RACE: VANILLA (the game's courses, by cup) or CUSTOM (/kart-custom-map)
        shine_panel(c,92,48,424,31);racing_text(c,"SINGLE RACE  /  "+upper(tracks_engine),304,49,23,0xfff2bdff,true,true);
        classic_button(c,"VANILLA",18,88,284,28,300,tracks_tab==0);
        classic_button(c,("CUSTOM ("+std::to_string(custom_tracks.size())+")").c_str(),306,88,284,28,301,tracks_tab==1);
        const unsigned n=tracks_count(),first=tracks_index/7*7;
        const char* cups[]={"MUSHROOM CUP","FLOWER CUP","STAR CUP","SPECIAL CUP"};
        for(unsigned i=first;i<std::min(n,first+7);++i){
            const float y=124+(i-first)*34.f;
            smooth_panel(c,18,y,572,32,4,i==tracks_index?0x174c98ff:0x082c68ff);
            if(i==tracks_index || classic_focused(200+(int)i))classic_outline(c,18,y,572,32);
            std::string title,sub,side;
            if(tracks_tab){const auto& t=custom_tracks[i];title=t.name;sub=(t.author.empty()?std::string():"BY "+t.author+"  /  ")+"ON "+t.slot;
                char mb[24];snprintf(mb,sizeof(mb),"%.0f MB",std::max(1.0,t.megabytes));side=mb;}
            else {title=content::courses[i].name;sub=cups[i/4];side=std::to_string(i%4+1)+" / 4";}
            racing_text(c,title,26,y+1,std::min(15.f,430/std::max(1.f,classic_text_width(title,1))),0xfff1bdff);
            racing_text(c,sub,26,y+21,std::min(8.f,430/std::max(1.f,classic_text_width(sub,1))),0xcce2ffff);
            racing_text(c,side,520,y+9,11,0xe0f5caff,true);
            hit(18,y,572,32,200+(int)i);
        }
        if(!n)racing_text(c,custom_loaded?"NO CUSTOM TRACKS YET: ADD ONE IN DISCORD WITH /KART-CUSTOM-MAP":"LOADING THE CUSTOM TRACKS...",304,230,13,0xffed9aff,true);
        if(n>7){classic_button(c,"< PREVIOUS",120,365,98,23,310);classic_button(c,"NEXT >",390,365,98,23,311);
            racing_text(c,std::to_string(first/7+1)+" / "+std::to_string((n+6)/7),304,370,11,0xeaf1ffff,true);}
        racing_text(c,"LEFT / RIGHT: VANILLA OR CUSTOM    A: RACE IT    B: BACK",250,412,10,0xeaf1ffff,true);
        classic_button(c,"BACK",510,407,84,27,-2);
    }else if(page==Page::Browser) {
        shine_panel(c,92,48,424,31);racing_text(c,"SERVER BROWSER",304,49,23,0xfff2bdff,true,true);
        classic_button(c,("SEARCH: "+(browser.query.empty()?std::string("LOBBY NAME"):browser.query)).c_str(),18,91,302,28,1000);
        classic_button(c,mkdd::online::LobbyBrowser::sort_label(browser.sort),329,91,261,28,1001);
        classic_button(c,browser.joinable_only?"JOINABLE ONLY: ON":"JOINABLE ONLY: OFF",18,128,180,23,1002);
        classic_button(c,busy() && work==Work::Browse?"REFRESHING...":"REFRESH",492,128,98,23,1003);
        auto rows=browser.visible();if(browser_offset>=rows.size())browser_offset=rows.empty()?0:unsigned((rows.size()-1)/5*5);
        racing_text(c,std::to_string(rows.size())+" LOBBIES / LAN FIRST",210,134,11,0xeaf1ffff);
        racing_text(c,"LOBBY",26,159,11);racing_text(c,"PLAYERS",359,159,11);racing_text(c,"PING",439,159,11);
        const bool stale=!broker_seen.time_since_epoch().count() || std::chrono::steady_clock::now()-broker_seen>std::chrono::seconds(12);
        for(unsigned i=browser_offset;i<std::min<unsigned>(browser_offset+5,rows.size());++i){
            const auto& row=rows[i];float y=179+(i-browser_offset)*34.f;
            smooth_panel(c,18,y,572,32,4,row.id==browser.selected?0x174c98ff:0x082c68ff);
            if(classic_focused(1100+(int)i))classic_outline(c,18,y,572,32);
            racing_text(c,row.name,26,y+1,std::min(15.f,300/std::max(1.f,classic_text_width(row.name,1))),0xfff1bdff);
            racing_text(c,(row.network=="lan"?"LAN / ":"INTERNET / ")+row.status(),26,y+21,8,0xcce2ffff);
            racing_text(c,std::to_string(row.players)+"/"+std::to_string(row.capacity),378,y+8,16,0xffffffff,true);
            racing_text(c,row.ping(),462,y+10,row.ping_us<0?8:12,0xe0f5caff,true);
            racing_text(c,stale?"STALE":row.joinable()?"JOIN >":"VIEW",551,y+10,11,0xffed9aff,true);
            hit(18,y,572,32,1100+(int)i);
        }
        if(rows.empty())racing_text(c,busy()?"FINDING PUBLIC LOBBIES...":"NO MATCHING LOBBIES",304,245,19,0xffed9aff,true);
        classic_button(c,"< PREVIOUS",195,376,98,23,1004);classic_button(c,"NEXT >",312,376,98,23,1005);
        racing_text(c,std::to_string(rows.empty()?0:browser_offset/5+1)+" / "+std::to_string((rows.size()+4)/5),304,410,10,0xeaf1ffff,true);
        classic_button(c,busy() && work==Work::Join?"CANCEL":"BACK",510,407,84,27,-2);
        if(!message.empty()){box(c,18,351,572,20,0x031435ee);racing_text(c,message,304,353,std::min(11.f,560/std::max(1.f,classic_text_width(message,1))),0xffed9aff,true);}
    }else if(page==Page::Code || page==Page::Initials || page==Page::Search || page==Page::RoomName) {
        const bool naming=page==Page::Initials,searching=page==Page::Search,room_naming=page==Page::RoomName;
        // A polished panel covers the lobby-specific subtitle on the shared base.
        shine_panel(c,92,48,424,31);racing_text(c,room_naming?"ROOM NAME":searching?"SEARCH LOBBY NAME":naming?"YOUR NAME":"ENTER ROOM CODE",304,49,23,0xfff2bdff,true,true);
        std::string shown=room_naming?draft_lobby_name:searching?browser.query:naming?draft_initials:code;while(shown.size()<(searching || room_naming?1u:naming?7u:8u))shown+='-';
        shine_panel(c,167,91,274,44);racing_text(c,shown,304,94,std::min(31.f,258/std::max(1.f,classic_text_width(shown,1))),0xffec83ff,true,true);
        racing_text(c,message.empty()?"TYPE DIRECTLY OR SELECT A KEY":message,304,143,message.empty()?13:11,0xe6f1ffff,true);
        for(unsigned i=0;i<36;++i){auto [x,y]=key_position(i);y-=17;const bool allowed=naming || searching || room_naming || strchr(alphabet,keyboard_keys[i]);shine_panel(c,x-4,y-5,39,31);if(classic_focused((int)i))classic_outline(c,x-4,y-5,39,31);racing_text(c,std::string(1,keyboard_keys[i]),x+15,y-3,23,allowed?0xffffffff:0x6d7b91ff,true);if(allowed)hit(x-4,y-5,39,31,i);}
        classic_button(c,"DELETE",86,336,122,32,36);classic_button(c,room_naming?"SAVE ROOM NAME":searching?"VIEW RESULTS":naming?"SAVE NAME":"JOIN ROOM",359,336,163,32,37,true);
        if(searching || room_naming)classic_button(c,"SPACE",232,336,103,32,38);
        else if(!naming)classic_button(c,"BROWSE PUBLIC LOBBIES",154,373,300,26,38);
        classic_footer(c);
    }
    if(page==Page::LeaveConfirm || page==Page::KickConfirm) {
        clickable.clear();box(c,0,0,608,448,0x010927c9);shine_panel(c,112,137,384,174);
        const bool leave=page==Page::LeaveConfirm;
        racing_text(c,leave?"LEAVE ROOM?":"REMOVE "+kick_name+"?",304,152,29,0xffec8fff,true,true);
        racing_text(c,"ARE YOU SURE?",304,195,18,0xffffffff,true);
        racing_text(c,leave?(room_reply.at("room").at("host").boolean()?"THIS CLOSES THE ROOM FOR EVERYONE":"YOU CAN REJOIN USING THE ROOM CODE"):"THEY CAN REJOIN USING THE ROOM CODE",304,225,12,0xbedfffff,true);
        classic_button(c,leave?"NO, STAY":"KEEP PLAYER",132,262,159,31,0);
        classic_button(c,leave?"YES, LEAVE":"REMOVE PLAYER",315,262,159,31,1,true);

    }
    if(!message.empty() && page!=Page::Browser && page!=Page::Search && page!=Page::Code && page!=Page::RoomName){box(c,45,379,518,18,0x031435e8);racing_text(c,message,304,380,12,0xffed9aff,true);}
    desktop_pointer::publish("online-"+std::to_string((int)page),clickable,16.f/9.f);
    return true;
}
