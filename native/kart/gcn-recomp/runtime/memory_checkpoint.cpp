#include "memory_checkpoint.h"
#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <stdexcept>
#include <thread>
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#endif

bool checkpoint_memory_enabled() { return std::getenv("GCN_WRITE_WATCH")!=nullptr; }
void* checkpoint_memory_reserve(size_t bytes) {
#ifdef _WIN32
    return VirtualAlloc(nullptr,bytes,MEM_RESERVE|MEM_WRITE_WATCH,PAGE_READWRITE);
#elif defined(__EMSCRIPTEN__)
    return aligned_alloc(65536,(bytes+65535)&~size_t(65535));
#else
    throw std::logic_error("Write-watch checkpoints require Windows");
#endif
}
#ifdef __EMSCRIPTEN__
// The browser has no write-watch pages, so every store to guest memory marks its 4 KB page
// itself: the recompiled code's stores and HOST_W (recomp.h), and the runtime's DMA engines
// through gcn_dirty_host. One byte per page of the 1 GB guest window, and of audio RAM.
extern "C" {
uint8_t g_wdirty[(0x40000000u>>12)+1];
uint8_t g_adirty[(0x01000000u>>12)+1];
}
extern uint8_t* g_mem;
extern uint8_t* g_aram;
extern "C" void gcn_dirty_host(const void* host,size_t bytes) {
    if(!bytes)return;
    const uintptr_t a=(uintptr_t)host;
    if(g_mem && a>=(uintptr_t)g_mem && a-(uintptr_t)g_mem<0x40000000u) {
        const uintptr_t o=a-(uintptr_t)g_mem,e=std::min<uintptr_t>(o+bytes-1,0x3FFFFFFFu);
        for(uintptr_t pg=o>>12;pg<=(e>>12);++pg)g_wdirty[pg]=1;
    } else if(g_aram && a>=(uintptr_t)g_aram && a-(uintptr_t)g_aram<0x01000000u) {
        const uintptr_t o=a-(uintptr_t)g_aram,e=std::min<uintptr_t>(o+bytes-1,0x00FFFFFFu);
        for(uintptr_t pg=o>>12;pg<=(e>>12);++pg)g_adirty[pg]=1;
    }
}
// The page marks for host address `data` (the start of a page).
static uint8_t* web_marks(uint8_t* data) {
    const uintptr_t a=(uintptr_t)data;
    if(g_mem && a>=(uintptr_t)g_mem && a-(uintptr_t)g_mem<0x40000000u)return g_wdirty+((a-(uintptr_t)g_mem)>>12);
    if(g_aram && a>=(uintptr_t)g_aram && a-(uintptr_t)g_aram<0x01000000u)return g_adirty+((a-(uintptr_t)g_aram)>>12);
    throw std::logic_error("Memory checkpoint region is outside guest memory");
}
#endif
struct MemoryTimeline::Image {
    using Page=std::vector<uint8_t>;
    std::shared_ptr<const int> owner;
    std::vector<std::shared_ptr<const Page>> pages;
};
struct MemoryTimeline::Impl {
    std::vector<Region> regions;
    std::vector<uint8_t*> pages;
    size_t page_size=0;
    std::shared_ptr<const int> owner=std::make_shared<const int>(0);
    std::thread::id thread=std::this_thread::get_id();
    Snapshot baseline;
    std::vector<void*> addresses;
    void check_thread() const {
        if(thread!=std::this_thread::get_id())throw std::logic_error("Memory checkpoint coordinator changed");
    }
    void check(const Snapshot& image) const {
        check_thread();
        if(!image || image->owner!=owner || image->pages.size()!=pages.size())
            throw std::logic_error("Memory checkpoint belongs to a different timeline");
    }
    std::vector<bool> dirty() {
        std::vector<bool> result(pages.size(),false);
#ifdef _WIN32
        size_t offset=0;
        for(const auto& region:regions) {
            ULONG_PTR count=addresses.size();DWORD granularity=0;
            if(GetWriteWatch(WRITE_WATCH_FLAG_RESET,region.data,region.size,addresses.data(),&count,&granularity) || granularity!=page_size)
                throw std::runtime_error("GetWriteWatch failed or changed page granularity");
            for(size_t i=0;i<count;++i) {
                auto address=reinterpret_cast<uintptr_t>(addresses[i]);
                const auto begin=reinterpret_cast<uintptr_t>(region.data);
                if(address<begin || address>=begin+region.size || (address-begin)%page_size)
                    throw std::runtime_error("GetWriteWatch returned an invalid page");
                result[offset+(address-begin)/page_size]=true;
            }
            offset+=region.size/page_size;
        }
#elif defined(__EMSCRIPTEN__)
        size_t offset=0;
        for(const auto& region:regions) {
            uint8_t* marks=web_marks(region.data);const size_t n=region.size/page_size;
            for(size_t i=0;i<n;++i)if(marks[i]){result[offset+i]=true;marks[i]=0;}
            offset+=n;
        }
#else
        throw std::logic_error("Write-watch checkpoints require Windows");
#endif
        return result;
    }
    void reset() {
#ifdef _WIN32
        for(const auto& region:regions)if(ResetWriteWatch(region.data,region.size))
            throw std::runtime_error("ResetWriteWatch failed");
#elif defined(__EMSCRIPTEN__)
        for(const auto& region:regions)memset(web_marks(region.data),0,region.size/page_size);
#endif
    }
};
MemoryTimeline::MemoryTimeline(std::vector<Region> regions):impl(std::make_unique<Impl>()) {
#ifdef _WIN32
    SYSTEM_INFO info;GetSystemInfo(&info);impl->page_size=info.dwPageSize;
#elif defined(__EMSCRIPTEN__)
    impl->page_size=4096;
#else
    throw std::logic_error("Write-watch checkpoints require Windows");
#endif
    if(regions.empty())throw std::invalid_argument("Empty memory checkpoint regions");
    const size_t size=impl->page_size;
    for(size_t i=0;i<regions.size();++i) {
        const auto& region=regions[i];const auto begin=reinterpret_cast<uintptr_t>(region.data);
        if(!begin || !region.size || begin%size || region.size%size || begin+region.size<begin)
            throw std::invalid_argument("Memory checkpoint region is not page-aligned");
        for(size_t j=0;j<i;++j) {
            const auto other=reinterpret_cast<uintptr_t>(regions[j].data);
            if(begin<other+regions[j].size && other<begin+region.size)
                throw std::invalid_argument("Overlapping memory checkpoint regions");
        }
        for(size_t offset=0;offset<region.size;offset+=size)impl->pages.push_back(region.data+offset);
    }
    impl->regions=std::move(regions);impl->addresses.resize(impl->pages.size());
}
MemoryTimeline::~MemoryTimeline()=default;
MemoryTimeline::Snapshot MemoryTimeline::capture() {
    auto& s=*impl;s.check_thread();const auto dirty=s.dirty();
    auto image=std::make_shared<Image>();image->owner=s.owner;
    if(s.baseline)image->pages=s.baseline->pages;else image->pages.resize(s.pages.size());
    for(size_t i=0;i<s.pages.size();++i)if(!image->pages[i] || (dirty[i] && std::memcmp(s.pages[i],image->pages[i]->data(),s.page_size)))
        image->pages[i]=std::make_shared<const Image::Page>(s.pages[i],s.pages[i]+s.page_size);
    s.baseline=image;return image;
}
void MemoryTimeline::restore(const Snapshot& image) {
    auto& s=*impl;s.check(image);const auto dirty=s.dirty();
    for(size_t i=0;i<s.pages.size();++i)
        if(!s.baseline || dirty[i] || s.baseline->pages[i]!=image->pages[i])
            if(std::memcmp(s.pages[i],image->pages[i]->data(),s.page_size))
                std::memcpy(s.pages[i],image->pages[i]->data(),s.page_size);
    s.reset();s.baseline=image;
}
bool MemoryTimeline::matches(const Snapshot& image) const {
    const auto& s=*impl;s.check(image);
    for(size_t i=0;i<s.pages.size();++i)if(std::memcmp(s.pages[i],image->pages[i]->data(),s.page_size))return false;
    return true;
}
