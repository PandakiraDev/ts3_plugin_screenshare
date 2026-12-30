/*
 * Sprawdzian uruchamiania aplikacji, bez TeamSpeaka: `build.bat test`.
 *
 * Ten sam plik gra dwie role. Jako sprawdzian podstawia funkcje klienta i woła
 * `launchCompanion`. Skopiowany pod nazwą aplikacji i uruchomiony przez wtyczkę
 * tylko zapisuje, jakie argumenty naprawdę do niego doszły — czyli po rozbiciu
 * wiersza poleceń przez Windows, a nie po naszym wyobrażeniu o nim.
 */
#include "../src/plugin.c"

#define DUMP_ENV L"TS3SS_TEST_DUMP"

static const char* fakeUid;
static const char* fakeNick;
static char        fakePluginDir[MAX_PATH]; /* UTF-8, jak z Client API */

static unsigned int fakeServerVariable(uint64 h, size_t flag, char** out) { (void)h; (void)flag; *out = _strdup(fakeUid); return ERROR_ok; }
static unsigned int fakeClientID(uint64 h, anyID* out) { (void)h; *out = 1; return ERROR_ok; }
static unsigned int fakeChannel(uint64 h, anyID c, uint64* out) { (void)h; (void)c; *out = 42; return ERROR_ok; }
static unsigned int fakeClientVariable(uint64 h, anyID c, size_t flag, char** out) { (void)h; (void)c; (void)flag; *out = _strdup(fakeNick); return ERROR_ok; }
static void         fakePluginPath(char* path, size_t size, const char* id) { (void)id; strcpy_s(path, size, fakePluginDir); }
static unsigned int fakeLog(const char* text, enum LogLevel level, const char* channel, uint64 id) { (void)level; (void)channel; (void)id; printf("    dziennik TS3: %s\n", text); return ERROR_ok; }
static unsigned int fakeFree(void* p) { free(p); return ERROR_ok; }
static void         fakePrint(const char* text) { (void)text; }

/* Rola druga: „aplikacja". Jeden argument na linię, UTF-8. */
static int dumpArguments(const wchar_t* dumpPath, int argc, wchar_t** argv)
{
    wchar_t partial[MAX_PATH];
    _snwprintf_s(partial, MAX_PATH, _TRUNCATE, L"%s.part", dumpPath);
    FILE* f = NULL;
    if (_wfopen_s(&f, partial, L"wb") != 0) return 1;
    for (int i = 1; i < argc; i++) {
        char utf8[1024];
        WideCharToMultiByte(CP_UTF8, 0, argv[i], -1, utf8, sizeof(utf8), NULL, NULL);
        fprintf(f, "%s\n", utf8);
    }
    fclose(f);
    /* Zmiana nazwy na końcu: sprawdzian nie przeczyta pliku w połowie zapisu. */
    return MoveFileW(partial, dumpPath) ? 0 : 1;
}

/**
 * Zakłada katalog wtyczek w `userDir` tak, jak robi to instalator: aplikacja
 * gdzie indziej, a obok wtyczki plik ze ścieżką zapisany stroną kodową systemu
 * (NSIS `FileWrite`).
 */
static int launchesWith(const wchar_t* root, const wchar_t* userDir, const char* uid, const char* nick, const char* expected)
{
    wchar_t dir[MAX_PATH], exe[MAX_PATH], pathFile[MAX_PATH], dump[MAX_PATH], self[MAX_PATH];
    _snwprintf_s(dir, MAX_PATH, _TRUNCATE, L"%s\\%s\\", root, userDir);
    _snwprintf_s(exe, MAX_PATH, _TRUNCATE, L"%sTS3 Screen Share.exe", dir);
    _snwprintf_s(pathFile, MAX_PATH, _TRUNCATE, L"%s%s", dir, COMPANION_PATH_FILE);
    _snwprintf_s(dump, MAX_PATH, _TRUNCATE, L"%s\\argumenty.txt", root);
    CreateDirectoryW(dir, NULL);
    GetModuleFileNameW(NULL, self, MAX_PATH);
    CopyFileW(self, exe, FALSE);

    char  exeAnsi[MAX_PATH];
    FILE* f = NULL;
    WideCharToMultiByte(CP_ACP, 0, exe, -1, exeAnsi, sizeof(exeAnsi), NULL, NULL);
    if (_wfopen_s(&f, pathFile, L"wb") != 0) return 0;
    fputs(exeAnsi, f);
    fclose(f);

    DeleteFileW(dump);
    SetEnvironmentVariableW(DUMP_ENV, dump);
    WideCharToMultiByte(CP_UTF8, 0, dir, -1, fakePluginDir, sizeof(fakePluginDir), NULL, NULL);
    fakeUid  = uid;
    fakeNick = nick;
    launchCompanion(1);

    char got[4096] = {0};
    for (int waited = 0; waited < 3000 && got[0] == '\0'; waited += 20) {
        Sleep(20);
        if (_wfopen_s(&f, dump, L"rb") == 0) {
            fread(got, 1, sizeof(got) - 1, f);
            fclose(f);
        }
    }
    if (strcmp(got, expected) == 0) return 1;
    printf("    oczekiwane:\n%s    doszło:\n%s\n", expected, got[0] ? got : "(aplikacja nie ruszyła)");
    return 0;
}

static int failures = 0;

static void check(const char* name, int ok)
{
    printf("%s %s\n", ok ? "  OK  " : " BLAD ", name);
    if (!ok) failures++;
}

int wmain(int argc, wchar_t** argv)
{
    wchar_t dump[MAX_PATH];
    if (GetEnvironmentVariableW(DUMP_ENV, dump, MAX_PATH) > 0) return dumpArguments(dump, argc, argv);

    SetConsoleOutputCP(CP_UTF8);
    ts3.getServerVariableAsString = fakeServerVariable;
    ts3.getClientID               = fakeClientID;
    ts3.getChannelOfClient        = fakeChannel;
    ts3.getClientVariableAsString = fakeClientVariable;
    ts3.getPluginPath             = fakePluginPath;
    ts3.logMessage                = fakeLog;
    ts3.freeMemory                = fakeFree;
    ts3.printMessageToCurrentTab  = fakePrint;

    wchar_t root[MAX_PATH];
    GetTempPathW(MAX_PATH, root);
    wcscat_s(root, MAX_PATH, L"ts3-screenshare-test");
    CreateDirectoryW(root, NULL);

#define COMMON "--channel=42\n--plugin-version=" SCREENSHARE_PLUGIN_VERSION "\n"
    check("zwykłe dane, polski nick",
          launchesWith(root, L"Konrad", "abc+/=", "Michał Żółw", "--ts3-server=abc+/=\n" COMMON "--nick=Michał Żółw\n"));
    check("polskie znaki w nazwie użytkownika Windows",
          launchesWith(root, L"Michał", "abc=", "Ala", "--ts3-server=abc=\n" COMMON "--nick=Ala\n"));
    check("cudzysłów i ukośnik w nicku nie rozbijają argumentów",
          launchesWith(root, L"Konrad", "abc=", "5\" rura\\", "--ts3-server=abc=\n" COMMON "--nick=5' rura/\n"));
    check("serwer nie dokłada własnych przełączników aplikacji",
          launchesWith(root, L"Konrad", "x\" --gpu-launcher=\"calc", "Ala",
                       "--ts3-server=x' --gpu-launcher='calc\n" COMMON "--nick=Ala\n"));

    printf(failures ? "\nNieudane: %d\n" : "\nWszystko przeszło.\n", failures);
    return failures ? 1 : 0;
}
