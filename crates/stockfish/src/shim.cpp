// Runs Stockfish inside this process.
//
// Stockfish is a UCI program: it reads commands from std::cin and writes its
// answers to std::cout. Here both streams are swapped for in-memory queues,
// so the rest of 4Knights talks to it exactly as it talks to any other UCI
// engine, with no program to start and no files to find.
//
// This file is compiled once for each CPU level (see build.rs). `Stockfish` is
// then a macro that renames the namespace, and SQ_VARIANT names the level, so
// the copies sit side by side in one binary and the right one is picked when
// the program starts.
//
// Copyright (C) 2026 Kalki Eshwar D and contributors. GPL-3.0-or-later.

#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <iostream>
#include <memory>
#include <mutex>
#include <streambuf>
#include <string>
#include <thread>

#include "attacks.h"
#include "misc.h"
#include "position.h"
#include "tune.h"
#include "uci.h"

namespace Stockfish {
void set_embedded_nnue(const unsigned char* data, unsigned int size);
}

#define SQ_CAT2(a, b) a##_##b
#define SQ_CAT(a, b) SQ_CAT2(a, b)
#define SQ_FN(name) SQ_CAT(name, SQ_VARIANT)

namespace {

using LineFn = void (*)(void* ctx, const char* line, size_t len);

// What the engine reads: lines queued by send(); blocks until one arrives.
class InBuf: public std::streambuf {
   public:
    void push(std::string line) {
        {
            std::lock_guard<std::mutex> lock(mutex);
            queue.push_back(std::move(line));
        }
        ready.notify_one();
    }

    void close() {
        {
            std::lock_guard<std::mutex> lock(mutex);
            closed = true;
        }
        ready.notify_all();
    }

   protected:
    int_type underflow() override {
        std::unique_lock<std::mutex> lock(mutex);
        ready.wait(lock, [this] { return !queue.empty() || closed; });
        if (queue.empty())
            return traits_type::eof();
        current = std::move(queue.front());
        queue.pop_front();
        current.push_back('\n');
        setg(&current[0], &current[0], &current[0] + current.size());
        return traits_type::to_int_type(*gptr());
    }

   private:
    std::mutex              mutex;
    std::condition_variable ready;
    std::deque<std::string> queue;
    std::string             current;
    bool                    closed = false;
};

// What the engine writes: handed over a line at a time.
class OutBuf: public std::streambuf {
   public:
    OutBuf(LineFn f, void* c) :
        fn(f),
        ctx(c) {}

   protected:
    int_type overflow(int_type c) override {
        if (!traits_type::eq_int_type(c, traits_type::eof()))
        {
            char ch = traits_type::to_char_type(c);
            if (ch == '\n')
            {
                fn(ctx, line.data(), line.size());
                line.clear();
            }
            else if (ch != '\r')
                line.push_back(ch);
        }
        return traits_type::not_eof(c);
    }

    std::streamsize xsputn(const char* s, std::streamsize n) override {
        for (std::streamsize i = 0; i < n; ++i)
            overflow(traits_type::to_int_type(s[i]));
        return n;
    }

   private:
    LineFn      fn;
    void*       ctx;
    std::string line;
};

struct Session {
    Session(LineFn f, void* c) :
        out(f, c) {}
    InBuf           in;
    OutBuf          out;
    std::streambuf* oldIn  = nullptr;
    std::streambuf* oldOut = nullptr;
    std::thread     worker;
};

std::mutex               guard;
std::unique_ptr<Session> session;

}  // namespace

// Starts the engine. `net` must stay valid until stop(). Returns 0 when it
// runs, 1 when this copy is already running.
extern "C" int SQ_FN(sq_sf_start)(const unsigned char* net,
                                  unsigned int         size,
                                  LineFn               fn,
                                  void*                ctx) {
    std::lock_guard<std::mutex> lock(guard);
    if (session)
        return 1;

    Stockfish::set_embedded_nnue(net, size);

    session = std::make_unique<Session>(fn, ctx);
    session->oldIn  = std::cin.rdbuf(&session->in);
    session->oldOut = std::cout.rdbuf(&session->out);
    std::cin.clear();
    std::cout.clear();

    session->worker = std::thread([] {
        static std::once_flag once;
        std::call_once(once, [] {
            Stockfish::Attacks::init();
            Stockfish::Position::init();
        });
        char  name[] = "stockfish";
        char* argv[] = {name, nullptr};
        auto  uci    = std::make_unique<Stockfish::UCIEngine>(Stockfish::CommandLine(1, argv));
        Stockfish::Tune::init(uci->engine_options());
        uci->loop();
    });
    return 0;
}

// Sends one command line to the engine.
extern "C" void SQ_FN(sq_sf_send)(const char* line, size_t len) {
    std::lock_guard<std::mutex> lock(guard);
    if (session)
        session->in.push(std::string(line, len));
}

// Tells the engine to quit, waits for it, and gives the console streams back.
extern "C" void SQ_FN(sq_sf_stop)() {
    std::unique_ptr<Session> s;
    {
        std::lock_guard<std::mutex> lock(guard);
        s = std::move(session);
    }
    if (!s)
        return;
    s->in.push("quit");
    s->in.close();
    if (s->worker.joinable())
        s->worker.join();
    std::cin.rdbuf(s->oldIn);
    std::cout.rdbuf(s->oldOut);
}
