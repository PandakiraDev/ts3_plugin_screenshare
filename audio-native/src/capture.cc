// Przechwytywanie dzwieku z JEDNEGO procesu (Windows Process Loopback).
//
// Dowod, ze API dziala per-proces, jest w ../probe.cpp i w README:
// proces grajacy dal 476 032 niezerowe probki, cichy w tym samym czasie 0.
//
// Podzial watkow: cala obsluga COM/WASAPI siedzi na watku roboczym (wlasne
// apartment MTA), a gotowe probki wedruja na watek JS przez
// ThreadSafeFunction. start() czeka tylko na sygnal "otwarte albo padlo",
// zeby blad aktywacji byl zwyklym wyjatkiem JS, a nie cisza w streamie.

#include <napi.h>

#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <wrl/implements.h>

#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <mutex>
#include <thread>
#include <vector>

using Microsoft::WRL::ClassicCom;
using Microsoft::WRL::FtmBase;
using Microsoft::WRL::Make;
using Microsoft::WRL::RuntimeClass;
using Microsoft::WRL::RuntimeClassFlags;

namespace {

// Process loopback NIE wspiera GetMixFormat — format trzeba podac wprost.
constexpr WORD CHANNELS = 2;
constexpr DWORD SAMPLE_RATE = 48000;
constexpr WORD BITS = 32;  // float32
constexpr WORD BLOCK_ALIGN = CHANNELS * BITS / 8;

WAVEFORMATEX FormatPcm() {
    WAVEFORMATEX fmt = {};
    fmt.wFormatTag = WAVE_FORMAT_IEEE_FLOAT;
    fmt.nChannels = CHANNELS;
    fmt.nSamplesPerSec = SAMPLE_RATE;
    fmt.wBitsPerSample = BITS;
    fmt.nBlockAlign = BLOCK_ALIGN;
    fmt.nAvgBytesPerSec = SAMPLE_RATE * BLOCK_ALIGN;
    return fmt;
}

// ActivateAudioInterfaceAsync jest asynchroniczne — handler budzi nasz event.
class ActivationHandler
    : public RuntimeClass<RuntimeClassFlags<ClassicCom>, FtmBase,
                          IActivateAudioInterfaceCompletionHandler> {
public:
    HANDLE done = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    HRESULT status = E_FAIL;
    IAudioClient* client = nullptr;

    STDMETHODIMP ActivateCompleted(IActivateAudioInterfaceAsyncOperation* op) override {
        HRESULT hr = S_OK;
        IUnknown* unk = nullptr;
        op->GetActivateResult(&hr, &unk);
        status = hr;
        if (SUCCEEDED(hr) && unk) unk->QueryInterface(__uuidof(IAudioClient), (void**)&client);
        if (unk) unk->Release();
        SetEvent(done);
        return S_OK;
    }

    ~ActivationHandler() override {
        if (done) CloseHandle(done);
    }
};

}  // namespace

class AudioCapture : public Napi::ObjectWrap<AudioCapture> {
public:
    static Napi::Object Init(Napi::Env env, Napi::Object exports);
    explicit AudioCapture(const Napi::CallbackInfo& info);
    ~AudioCapture() override;

private:
    Napi::Value Start(const Napi::CallbackInfo& info);
    Napi::Value Stop(const Napi::CallbackInfo& info);

    void CaptureLoop();
    HRESULT Open(IAudioClient** client, IAudioCaptureClient** capture, HANDLE* audioEvent);
    void StopWorker();
    static void StopAtExit(void* self) { static_cast<AudioCapture*>(self)->StopWorker(); }

    DWORD pid_ = 0;
    std::thread worker_;
    HANDLE stopEvent_ = nullptr;
    Napi::ThreadSafeFunction tsfn_;

    // Sygnal z watku roboczego: "strumien otwarty albo aktywacja padla".
    std::mutex startMutex_;
    std::condition_variable startCv_;
    bool startDone_ = false;
    HRESULT startHr_ = E_FAIL;
};

AudioCapture::AudioCapture(const Napi::CallbackInfo& info)
    : Napi::ObjectWrap<AudioCapture>(info) {
    Napi::Env env = info.Env();

    if (info.Length() < 1 || !info[0].IsNumber()) {
        Napi::TypeError::New(env, "PID musi byc liczba").ThrowAsJavaScriptException();
        return;
    }
    pid_ = info[0].As<Napi::Number>().Uint32Value();

    // Windows aktywuje loopback dla nieistniejacego procesu BEZ bledu i podaje
    // cisze w nieskonczonosc. Sprawdzamy wiec sami, zeby zle mapowanie okna na
    // PID bylo glosnym wyjatkiem, a nie niemym streamem.
    HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid_);
    if (process) {
        CloseHandle(process);
    } else if (GetLastError() == ERROR_INVALID_PARAMETER) {
        // Tylko ten kod oznacza "nie ma takiego PID-u". ACCESS_DENIED znaczy,
        // ze proces istnieje, ale nalezy do kogos innego — to nie jest powod
        // do odmowy, bo loopback i tak zadziala.
        char message[96];
        snprintf(message, sizeof(message), "Proces %lu nie istnieje",
                 (unsigned long)pid_);
        Napi::Error::New(env, message).ThrowAsJavaScriptException();
        return;
    }
}

AudioCapture::~AudioCapture() {
    StopWorker();
}

HRESULT AudioCapture::Open(IAudioClient** client, IAudioCaptureClient** capture,
                           HANDLE* audioEvent) {
    AUDIOCLIENT_ACTIVATION_PARAMS params = {};
    params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    params.ProcessLoopbackParams.TargetProcessId = pid_;
    // TREE: lapiemy tez procesy potomne — przegladarki i gry rozdzielaja audio
    // na osobne procesy renderujace.
    params.ProcessLoopbackParams.ProcessLoopbackMode =
        PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;

    PROPVARIANT pv = {};
    pv.vt = VT_BLOB;
    pv.blob.cbSize = sizeof(params);
    pv.blob.pBlobData = (BYTE*)&params;

    auto handler = Make<ActivationHandler>();
    IActivateAudioInterfaceAsyncOperation* op = nullptr;
    HRESULT hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
                                             __uuidof(IAudioClient), &pv, handler.Get(), &op);
    if (op) op->Release();
    if (FAILED(hr)) return hr;

    if (WaitForSingleObject(handler->done, 5000) != WAIT_OBJECT_0) {
        return HRESULT_FROM_WIN32(ERROR_TIMEOUT);
    }
    if (FAILED(handler->status)) return handler->status;
    if (!handler->client) return E_NOINTERFACE;

    *client = handler->client;
    handler->client = nullptr;  // wlasnosc przechodzi na nas

    WAVEFORMATEX fmt = FormatPcm();
    hr = (*client)->Initialize(
        AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
        10000000, 0, &fmt, nullptr);
    if (FAILED(hr)) return hr;

    *audioEvent = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    hr = (*client)->SetEventHandle(*audioEvent);
    if (FAILED(hr)) return hr;

    hr = (*client)->GetService(__uuidof(IAudioCaptureClient), (void**)capture);
    if (FAILED(hr)) return hr;

    return (*client)->Start();
}

void AudioCapture::CaptureLoop() {
    HRESULT hrCom = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    const bool ownsCom = SUCCEEDED(hrCom);

    IAudioClient* client = nullptr;
    IAudioCaptureClient* capture = nullptr;
    HANDLE audioEvent = nullptr;

    HRESULT hr = Open(&client, &capture, &audioEvent);

    {
        std::lock_guard<std::mutex> lock(startMutex_);
        startHr_ = hr;
        startDone_ = true;
    }
    startCv_.notify_one();

    if (SUCCEEDED(hr)) {
        HANDLE waitHandles[2] = {stopEvent_, audioEvent};
        for (;;) {
            DWORD w = WaitForMultipleObjects(2, waitHandles, FALSE, 200);
            if (w == WAIT_OBJECT_0) break;  // stopEvent_

            UINT32 available = 0;
            while (SUCCEEDED(capture->GetNextPacketSize(&available)) && available > 0) {
                BYTE* data = nullptr;
                UINT32 frameCount = 0;
                DWORD flags = 0;
                if (FAILED(capture->GetBuffer(&data, &frameCount, &flags, nullptr, nullptr))) break;

                const size_t byteCount = (size_t)frameCount * BLOCK_ALIGN;
                auto* copy = new std::vector<uint8_t>(byteCount);
                // Bufor WASAPI przestaje byc nasz po ReleaseBuffer, wiec kopiujemy.
                // Przy fladze SILENT sterownik nie wypelnia bufora — sami dajemy zera.
                if (!(flags & AUDCLNT_BUFFERFLAGS_SILENT) && data) {
                    memcpy(copy->data(), data, byteCount);
                }
                capture->ReleaseBuffer(frameCount);

                tsfn_.BlockingCall(
                    copy, [](Napi::Env env, Napi::Function cb, std::vector<uint8_t>* buf) {
                        // Buffer::Copy, a NIE Buffer::New ze wskaznikiem zewnetrznym.
                        // Electron ma wlaczona klatke pamieci V8 i odrzuca zewnetrzne
                        // bufory ("External buffers are not allowed") — callback rzucal
                        // wyjatek ~100 razy na sekunde, a do JS nie trafial ani jeden
                        // pakiet. W samym Node dziala jedno i drugie, wiec testy vitest
                        // tego NIE wylapia. Straznikiem jest check/electron.js.
                        cb.Call({Napi::Buffer<uint8_t>::Copy(env, buf->data(), buf->size())});
                        delete buf;
                    });
            }
        }
        client->Stop();
    }

    if (capture) capture->Release();
    if (client) client->Release();
    if (audioEvent) CloseHandle(audioEvent);
    if (ownsCom) CoUninitialize();

    tsfn_.Release();
}

Napi::Value AudioCapture::Start(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();

    // stopEvent_ istnieje dokladnie wtedy, gdy watek roboczy zyje. Bez tej
    // blokady drugi start() przypisalby do zyjacego std::thread, co w C++
    // konczy sie std::terminate — proces ginie bez zadnego komunikatu.
    if (stopEvent_) {
        Napi::Error::New(env, "Przechwytywanie juz trwa").ThrowAsJavaScriptException();
        return env.Undefined();
    }

    if (info.Length() < 1 || !info[0].IsFunction()) {
        Napi::TypeError::New(env, "start() wymaga funkcji zwrotnej")
            .ThrowAsJavaScriptException();
        return env.Undefined();
    }

    stopEvent_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);  // reczny reset
    startDone_ = false;
    startHr_ = E_FAIL;

    tsfn_ = Napi::ThreadSafeFunction::New(env, info[0].As<Napi::Function>(),
                                          "ts3-audio-capture", 0, 1);
    // Program moze sie zamknac bez stop(). Node 24.24 wola wtedy destruktor, trzymajac
    // blokade tsfn_, na ktora czeka konczacy sie watek roboczy, i proces wisi bez konca.
    // Hak rusza wczesniej, bo Node wola je od najnowszego, a tsfn_ dodala swoj przed nami.
    napi_add_env_cleanup_hook(env, StopAtExit, this);
    worker_ = std::thread(&AudioCapture::CaptureLoop, this);

    HRESULT hr;
    {
        std::unique_lock<std::mutex> lock(startMutex_);
        startCv_.wait_for(lock, std::chrono::seconds(10), [this] { return startDone_; });
        hr = startHr_;
    }

    if (FAILED(hr)) {
        StopWorker();
        char message[192];
        snprintf(message, sizeof(message),
                 "Nie udalo sie otworzyc dzwieku procesu %lu (HRESULT 0x%08lX)",
                 (unsigned long)pid_, (unsigned long)hr);
        Napi::Error::New(env, message).ThrowAsJavaScriptException();
        return env.Undefined();
    }

    return env.Undefined();
}

void AudioCapture::StopWorker() {
    if (stopEvent_) {
        napi_remove_env_cleanup_hook(Env(), StopAtExit, this);
        SetEvent(stopEvent_);
    }
    if (worker_.joinable()) worker_.join();
    if (stopEvent_) {
        CloseHandle(stopEvent_);
        stopEvent_ = nullptr;
    }
}

Napi::Value AudioCapture::Stop(const Napi::CallbackInfo& info) {
    StopWorker();
    return info.Env().Undefined();
}

Napi::Object AudioCapture::Init(Napi::Env env, Napi::Object exports) {
    Napi::Function ctor = DefineClass(env, "AudioCapture",
                                      {
                                          InstanceMethod("start", &AudioCapture::Start),
                                          InstanceMethod("stop", &AudioCapture::Stop),
                                      });
    exports.Set("AudioCapture", ctor);

    // Format podajemy z C++, zeby byl jedno zrodlo prawdy. Renderer buduje
    // z tego AudioBuffer i nie moze zgadywac czestotliwosci.
    Napi::Object format = Napi::Object::New(env);
    format.Set("sampleRate", Napi::Number::New(env, SAMPLE_RATE));
    format.Set("channels", Napi::Number::New(env, CHANNELS));
    format.Set("bytesPerSample", Napi::Number::New(env, BITS / 8));
    format.Set("encoding", Napi::String::New(env, "float32"));
    exports.Set("FORMAT", format);

    return exports;
}

/**
 * Uchwyt okna -> PID wlasciciela.
 *
 * `desktopCapturer` w Electronie nadaje zrodlom id postaci "window:<HWND>:0",
 * wiec ta liczba to gotowy uchwyt okna. Bez tego kroku nie da sie powiazac
 * wybranego okna z procesem, ktorego dzwiek mamy przechwycic.
 *
 * Zwraca 0, gdy okno nie istnieje — wolajacy MUSI to sprawdzic, bo
 * przechwytywanie z nieistniejacego PID-u nie daje bledu, tylko cisze.
 */
static Napi::Value PidForWindow(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();

    if (info.Length() < 1 || !info[0].IsNumber()) {
        Napi::TypeError::New(env, "uchwyt okna musi byc liczba")
            .ThrowAsJavaScriptException();
        return env.Undefined();
    }

    HWND windowHandle = (HWND)(uintptr_t)info[0].As<Napi::Number>().Int64Value();
    if (!IsWindow(windowHandle)) return Napi::Number::New(env, 0);

    DWORD pid = 0;
    GetWindowThreadProcessId(windowHandle, &pid);
    return Napi::Number::New(env, pid);
}

/**
 * Zegary tego procesu maja byc dokladne takze wtedy, gdy jego okno jest
 * zminimalizowane albo calkiem zasloniete.
 *
 * Windows 11 domyslnie przestaje wtedy tego pilnowac. Przechwytywanie ekranu
 * odlicza klatki takim zegarem, wiec spadalo z 57 do 32 kl/s.
 *
 * Zwraca false, gdy Windows odmowil. Starsze wersje zegarow nie spowalniaja,
 * wiec odmowa niczego tam nie psuje.
 */
static Napi::Value KeepTimersPrecise(const Napi::CallbackInfo& info) {
    PROCESS_POWER_THROTTLING_STATE state = {};
    state.Version = PROCESS_POWER_THROTTLING_CURRENT_VERSION;
    state.ControlMask = PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION;
    // StateMask zostaje 0: "nie ignoruj prosb o dokladny zegar".
    BOOL accepted = SetProcessInformation(GetCurrentProcess(), ProcessPowerThrottling,
                                          &state, sizeof(state));
    return Napi::Boolean::New(info.Env(), accepted);
}

static Napi::Object InitAll(Napi::Env env, Napi::Object exports) {
    exports.Set("pidForWindow", Napi::Function::New(env, PidForWindow));
    exports.Set("keepTimersPrecise", Napi::Function::New(env, KeepTimersPrecise));
    return AudioCapture::Init(env, exports);
}

NODE_API_MODULE(audio_capture, InitAll)
