#define NOMINMAX
#include <windows.h>
#include <windowsx.h>
#include <dwmapi.h>
#include <gdiplus.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <shlwapi.h>
#include <tlhelp32.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#define MINTPY_STR2(x) #x
#define MINTPY_STR(x) MINTPY_STR2(x)
#define MINTPY_WIDE2(x) L##x
#define MINTPY_WIDE(x) MINTPY_WIDE2(x)
#ifdef MINTPY_VERSION_STR
#define MINTPY_VERSION_W MINTPY_WIDE(MINTPY_STR(MINTPY_VERSION_STR))
#else
#define MINTPY_VERSION_W L"6.2.2"
#endif

namespace {

constexpr wchar_t kSetupWindowClass[] = L"MintPySetupPlayerClass";
constexpr UINT WM_SETUP_DONE = WM_APP + 10;
constexpr UINT_PTR kAnimTimerId = 1;

constexpr float kWinDipW = 640.0f;
constexpr float kWinDipH = 412.0f;

constexpr uint64_t kCopyChunkBytes = 256 * 1024;

#pragma pack(push, 1)
struct PayloadFooter {
  uint64_t offset;
  uint64_t size;
  char magic[8];
};
#pragma pack(pop)

static_assert(sizeof(PayloadFooter) == 24, "PayloadFooter must be 24 bytes");

enum class Page {
  Welcome,
  Installing,
  Finished,
  Error,
  UninstallConfirm,
  Uninstalling,
  UninstallDone
};

enum class HitId {
  None = 0,
  Close,
  Minimize,
  Browse,
  CheckDesktop,
  CheckStartMenu,
  PrimaryAction,
  SecondaryAction,
  CheckLaunch
};

struct RectFBox {
  float x = 0, y = 0, w = 0, h = 0;
  bool contains(float px, float py) const {
    return px >= x && px <= (x + w) && py >= y && py <= (y + h);
  }
};

struct HitRegion {
  HitId id = HitId::None;
  RectFBox box{};
};

struct SetupState {
  HWND hwnd = nullptr;
  float dpi_scale = 1.0f;
  bool uninstall_mode = false;

  Page page = Page::Welcome;
  std::wstring install_dir;
  bool opt_desktop_shortcut = true;
  bool opt_startmenu_shortcut = true;
  bool opt_launch_after = true;

  std::atomic<int> progress_pct{0};
  std::atomic<int> active_step{0};
  std::mutex text_mutex;
  std::wstring status_text = L"Подготовка к установке...";
  std::wstring error_text;

  float vinyl_angle = 0.0f;
  float eq_phase = 0.0f;
  HitId hover_id = HitId::None;
  std::vector<HitRegion> hit_regions;

  Gdiplus::Bitmap* logo_bmp = nullptr;
};

SetupState g_st;

float S(float dip) { return dip * g_st.dpi_scale; }

void set_status(const std::wstring& s, int pct, int step = -1) {
  {
    std::lock_guard lk(g_st.text_mutex);
    g_st.status_text = s;
  }
  g_st.progress_pct.store(std::clamp(pct, 0, 100));
  if (step >= 0) g_st.active_step.store(step);
}

std::wstring get_status() {
  std::lock_guard lk(g_st.text_mutex);
  return g_st.status_text;
}

std::wstring get_self_exe_path() {
  wchar_t buf[MAX_PATH]{};
  GetModuleFileNameW(nullptr, buf, MAX_PATH);
  return buf;
}

std::wstring default_install_dir() {
  PWSTR raw = nullptr;
  std::wstring base;
  if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &raw)) && raw) {
    base = raw;
    CoTaskMemFree(raw);
  } else {
    wchar_t env[MAX_PATH]{};
    GetEnvironmentVariableW(L"LOCALAPPDATA", env, MAX_PATH);
    base = env;
  }
  return (std::filesystem::path(base) / L"Programs" / L"MintPy").wstring();
}

std::wstring get_known_dir(REFKNOWNFOLDERID id) {
  PWSTR raw = nullptr;
  std::wstring res;
  if (SUCCEEDED(SHGetKnownFolderPath(id, 0, nullptr, &raw)) && raw) {
    res = raw;
    CoTaskMemFree(raw);
  }
  return res;
}

void add_rounded_rect_path(Gdiplus::GraphicsPath& path, float x, float y, float w, float h, float r) {
  float d = std::min(r * 2.0f, std::min(w, h));
  if (d <= 0.5f) {
    path.AddRectangle(Gdiplus::RectF(x, y, w, h));
    return;
  }
  path.AddArc(x, y, d, d, 180.0f, 90.0f);
  path.AddArc(x + w - d, y, d, d, 270.0f, 90.0f);
  path.AddArc(x + w - d, y + h - d, d, d, 0.0f, 90.0f);
  path.AddArc(x, y + h - d, d, d, 90.0f, 90.0f);
  path.CloseFigure();
}

void fill_rounded_rect(Gdiplus::Graphics& g, const Gdiplus::Brush& br, float x, float y, float w, float h, float r) {
  Gdiplus::GraphicsPath p;
  add_rounded_rect_path(p, x, y, w, h, r);
  g.FillPath(&br, &p);
}

void draw_rounded_rect(Gdiplus::Graphics& g, const Gdiplus::Pen& pen, float x, float y, float w, float h, float r) {
  Gdiplus::GraphicsPath p;
  add_rounded_rect_path(p, x, y, w, h, r);
  g.DrawPath(&pen, &p);
}

Gdiplus::Bitmap* load_png_from_rcdata(HINSTANCE hInst, int resId) {
  HRSRC hRes = FindResourceW(hInst, MAKEINTRESOURCEW(resId), RT_RCDATA);
  if (!hRes) return nullptr;
  HGLOBAL hMem = LoadResource(hInst, hRes);
  if (!hMem) return nullptr;
  DWORD sz = SizeofResource(hInst, hRes);
  void* ptr = LockResource(hMem);
  if (!ptr || sz == 0) return nullptr;

  HGLOBAL hCopy = GlobalAlloc(GMEM_MOVEABLE, sz);
  if (!hCopy) return nullptr;
  void* dst = GlobalLock(hCopy);
  if (!dst) {
    GlobalFree(hCopy);
    return nullptr;
  }
  std::memcpy(dst, ptr, sz);
  GlobalUnlock(hCopy);

  IStream* stm = nullptr;
  if (FAILED(CreateStreamOnHGlobal(hCopy, TRUE, &stm)) || !stm) {
    GlobalFree(hCopy);
    return nullptr;
  }
  Gdiplus::Bitmap* bmp = Gdiplus::Bitmap::FromStream(stm);
  stm->Release();
  if (bmp && bmp->GetLastStatus() != Gdiplus::Ok) {
    delete bmp;
    return nullptr;
  }
  return bmp;
}

void kill_running_mintpy() {
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return;
  PROCESSENTRY32W pe{};
  pe.dwSize = sizeof(pe);
  DWORD self_pid = GetCurrentProcessId();
  if (Process32FirstW(snap, &pe)) {
    do {
      if (pe.th32ProcessID == self_pid) continue;
      if (_wcsicmp(pe.szExeFile, L"MintPy-Native.exe") == 0) {
        HANDLE hp = OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE, FALSE, pe.th32ProcessID);
        if (hp) {
          TerminateProcess(hp, 0);
          WaitForSingleObject(hp, 3000);
          CloseHandle(hp);
        }
      }
    } while (Process32NextW(snap, &pe));
  }
  CloseHandle(snap);
}

bool run_hidden_command(std::wstring cmdline) {
  STARTUPINFOW si{};
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESHOWWINDOW;
  si.wShowWindow = SW_HIDE;
  PROCESS_INFORMATION pi{};
  std::vector<wchar_t> mutable_cmd(cmdline.begin(), cmdline.end());
  mutable_cmd.push_back(L'\0');
  if (!CreateProcessW(nullptr, mutable_cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi)) {
    return false;
  }
  WaitForSingleObject(pi.hProcess, 180000);
  DWORD exit_code = 1;
  GetExitCodeProcess(pi.hProcess, &exit_code);
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  return exit_code == 0;
}

bool create_shortcut_w(const std::wstring& lnk_path, const std::wstring& target, const std::wstring& args,
                       const std::wstring& work_dir, const std::wstring& icon_path, const std::wstring& desc) {
  std::error_code ec;
  std::filesystem::create_directories(std::filesystem::path(lnk_path).parent_path(), ec);
  IShellLinkW* psl = nullptr;
  if (FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&psl)))) return false;
  psl->SetPath(target.c_str());
  if (!args.empty()) psl->SetArguments(args.c_str());
  if (!work_dir.empty()) psl->SetWorkingDirectory(work_dir.c_str());
  if (!icon_path.empty()) psl->SetIconLocation(icon_path.c_str(), 0);
  if (!desc.empty()) psl->SetDescription(desc.c_str());
  IPersistFile* ppf = nullptr;
  bool ok = false;
  if (SUCCEEDED(psl->QueryInterface(IID_PPV_ARGS(&ppf)))) {
    ok = SUCCEEDED(ppf->Save(lnk_path.c_str(), TRUE));
    ppf->Release();
  }
  psl->Release();
  return ok;
}

void write_hkcu_str(HKEY root, const wchar_t* subkey, const wchar_t* name, const std::wstring& val) {
  HKEY hk = nullptr;
  if (RegCreateKeyExW(root, subkey, 0, nullptr, 0, KEY_WRITE, nullptr, &hk, nullptr) == ERROR_SUCCESS) {
    RegSetValueExW(hk, name, 0, REG_SZ, reinterpret_cast<const BYTE*>(val.c_str()),
                   static_cast<DWORD>((val.size() + 1) * sizeof(wchar_t)));
    RegCloseKey(hk);
  }
}

void run_install_worker(std::wstring dest_dir, bool mk_desktop, bool mk_startmenu) {
  CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  struct ComGuard { ~ComGuard() { CoUninitialize(); } } com_guard;

  set_status(L"Остановка запущенного MintPy...", 8, 0);
  kill_running_mintpy();
  Sleep(250);

  std::wstring self_exe = get_self_exe_path();
  std::ifstream fin(std::filesystem::path(self_exe), std::ios::binary | std::ios::ate);
  if (!fin) {
    g_st.error_text = L"Не удалось открыть файл установщика.";
    PostMessageW(g_st.hwnd, WM_SETUP_DONE, 0, 0);
    return;
  }

  std::streamoff total_size = fin.tellg();
  if (total_size <= static_cast<std::streamoff>(sizeof(PayloadFooter))) {
    g_st.error_text = L"Установщик не содержит встроенного пакета файлов.";
    PostMessageW(g_st.hwnd, WM_SETUP_DONE, 0, 0);
    return;
  }

  PayloadFooter footer{};
  fin.seekg(total_size - static_cast<std::streamoff>(sizeof(PayloadFooter)));
  fin.read(reinterpret_cast<char*>(&footer), sizeof(footer));
  if (!fin || std::memcmp(footer.magic, "MINTPYZ1", 8) != 0 || footer.size == 0 ||
      footer.offset + footer.size + sizeof(PayloadFooter) > static_cast<uint64_t>(total_size)) {
    g_st.error_text = L"Повреждённый или неполный архив внутри MintPy-Setup.exe.";
    PostMessageW(g_st.hwnd, WM_SETUP_DONE, 0, 0);
    return;
  }

  wchar_t temp_dir[MAX_PATH]{};
  GetTempPathW(MAX_PATH, temp_dir);
  std::filesystem::path zip_tmp = std::filesystem::path(temp_dir) / (L"mintpy_setup_" + std::to_wstring(GetCurrentProcessId()) + L".zip");

  set_status(L"Подготовка архива плеера и yt-dlp...", 18, 1);
  {
    std::ofstream zout(zip_tmp, std::ios::binary | std::ios::trunc);
    if (!zout) {
      g_st.error_text = L"Нет доступа к временной папке Windows.";
      PostMessageW(g_st.hwnd, WM_SETUP_DONE, 0, 0);
      return;
    }
    fin.seekg(static_cast<std::streamoff>(footer.offset));
    std::vector<char> buf(kCopyChunkBytes);
    uint64_t rem = footer.size;
    uint64_t written = 0;
    while (rem > 0) {
      uint64_t chunk = std::min<uint64_t>(rem, buf.size());
      fin.read(buf.data(), static_cast<std::streamsize>(chunk));
      std::streamsize got = fin.gcount();
      if (got <= 0) break;
      zout.write(buf.data(), got);
      rem -= static_cast<uint64_t>(got);
      written += static_cast<uint64_t>(got);
      int pct = 18 + static_cast<int>((written * 20ULL) / footer.size);
      g_st.progress_pct.store(std::clamp(pct, 18, 38));
    }
    if (rem > 0 || !zout) {
      g_st.error_text = L"Ошибка чтения встроенного архива.";
      std::error_code ec;
      std::filesystem::remove(zip_tmp, ec);
      PostMessageW(g_st.hwnd, WM_SETUP_DONE, 0, 0);
      return;
    }
  }

  std::error_code ec;
  std::filesystem::path inst(dest_dir);
  std::filesystem::create_directories(inst, ec);
  if (ec) {
    std::filesystem::remove(zip_tmp, ec);
    g_st.error_text = L"Не удалось создать папку установки:\n" + dest_dir;
    PostMessageW(g_st.hwnd, WM_SETUP_DONE, 0, 0);
    return;
  }

  set_status(L"Распаковка MintPy и yt-dlp.exe...", 48, 1);
  bool extracted = run_hidden_command(L"tar.exe -xf \"" + zip_tmp.wstring() + L"\" -C \"" + inst.wstring() + L"\"");
  if (!extracted) {
    set_status(L"Распаковка (резервный режим)...", 62, 1);
    std::wstring ps_cmd = L"powershell.exe -NoProfile -ExecutionPolicy Bypass -Command \"Expand-Archive -LiteralPath '" +
                          zip_tmp.wstring() + L"' -DestinationPath '" + inst.wstring() + L"' -Force\"";
    extracted = run_hidden_command(ps_cmd);
  }
  std::filesystem::remove(zip_tmp, ec);

  if (!extracted || !std::filesystem::exists(inst / L"MintPy-Native.exe", ec)) {
    g_st.error_text = L"Не удалось распаковать файлы MintPy. Проверьте права на выбранную папку.";
    PostMessageW(g_st.hwnd, WM_SETUP_DONE, 0, 0);
    return;
  }

  set_status(L"Создание ярлыков и деинсталлятора...", 84, 2);
  // Write stub-only executable (without zip payload) as Uninstall.exe
  std::filesystem::path uninst_exe = inst / L"Uninstall.exe";
  {
    std::ofstream uout(uninst_exe, std::ios::binary | std::ios::trunc);
    if (uout) {
      fin.clear();
      fin.seekg(0);
      std::vector<char> buf(kCopyChunkBytes);
      uint64_t rem = footer.offset;
      while (rem > 0) {
        uint64_t chunk = std::min<uint64_t>(rem, buf.size());
        fin.read(buf.data(), static_cast<std::streamsize>(chunk));
        std::streamsize got = fin.gcount();
        if (got <= 0) break;
        uout.write(buf.data(), got);
        rem -= static_cast<uint64_t>(got);
      }
    }
  }
  fin.close();

  std::wstring native_exe = (inst / L"MintPy-Native.exe").wstring();
  std::wstring icon_file = (inst / L"assets" / L"app-icon.ico").wstring();
  if (!std::filesystem::exists(icon_file, ec)) icon_file = native_exe;

  if (mk_desktop) {
    std::wstring desktop = get_known_dir(FOLDERID_Desktop);
    if (!desktop.empty()) {
      create_shortcut_w((std::filesystem::path(desktop) / L"MintPy.lnk").wstring(),
                        native_exe, L"", inst.wstring(), icon_file, L"MintPy Zen Audio Player");
    }
  }
  if (mk_startmenu) {
    std::wstring programs = get_known_dir(FOLDERID_Programs);
    if (!programs.empty()) {
      std::filesystem::path sm = std::filesystem::path(programs) / L"MintPy";
      create_shortcut_w((sm / L"MintPy.lnk").wstring(),
                        native_exe, L"", inst.wstring(), icon_file, L"MintPy Zen Audio Player");
      create_shortcut_w((sm / L"Удалить MintPy.lnk").wstring(),
                        uninst_exe.wstring(), L"--uninstall", inst.wstring(), icon_file, L"Удалить MintPy");
    }
  }

  set_status(L"Регистрация MintPy в Windows...", 94, 2);
  write_hkcu_str(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\MintPy-Native.exe", nullptr, native_exe);
  write_hkcu_str(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\MintPy-Native.exe", L"Path", inst.wstring());

  const wchar_t* uninst_key = L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\MintPy";
  write_hkcu_str(HKEY_CURRENT_USER, uninst_key, L"DisplayName", L"MintPy Zen Audio Player");
  write_hkcu_str(HKEY_CURRENT_USER, uninst_key, L"DisplayVersion", MINTPY_VERSION_W);
  write_hkcu_str(HKEY_CURRENT_USER, uninst_key, L"Publisher", L"Dasert");
  write_hkcu_str(HKEY_CURRENT_USER, uninst_key, L"URLInfoAbout", L"https://github.com/dasert45t15/MintPy");
  write_hkcu_str(HKEY_CURRENT_USER, uninst_key, L"DisplayIcon", native_exe + L",0");
  write_hkcu_str(HKEY_CURRENT_USER, uninst_key, L"InstallLocation", inst.wstring());
  write_hkcu_str(HKEY_CURRENT_USER, uninst_key, L"UninstallString", L"\"" + uninst_exe.wstring() + L"\" --uninstall");

  set_status(L"Готово!", 100, 3);
  PostMessageW(g_st.hwnd, WM_SETUP_DONE, 1, 0);
}

void run_uninstall_worker(std::wstring inst_dir) {
  CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  struct ComGuard { ~ComGuard() { CoUninitialize(); } } com_guard;

  set_status(L"Закрываем запущенный плеер...", 20, 0);
  kill_running_mintpy();
  Sleep(250);

  std::error_code ec;
  set_status(L"Удаляем ярлыки и записи Windows...", 50, 1);
  std::wstring desktop = get_known_dir(FOLDERID_Desktop);
  if (!desktop.empty()) std::filesystem::remove(std::filesystem::path(desktop) / L"MintPy.lnk", ec);
  std::wstring programs = get_known_dir(FOLDERID_Programs);
  if (!programs.empty()) std::filesystem::remove_all(std::filesystem::path(programs) / L"MintPy", ec);

  RegDeleteTreeW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\MintPy");
  RegDeleteTreeW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\MintPy-Native.exe");

  set_status(L"Удаляем файлы программы...", 82, 2);
  std::filesystem::path inst(inst_dir);
  for (const auto& name : {L"shared", L"assets", L"src", L"src_mobile", L"bin"}) {
    std::filesystem::remove_all(inst / name, ec);
  }
  for (const auto& f : {L"MintPy-Native.exe", L"WebView2Loader.dll", L"package.json", L"LICENSE", L"README.md"}) {
    std::filesystem::remove(inst / f, ec);
  }

  set_status(L"MintPy удалён с компьютера.", 100, 3);
  PostMessageW(g_st.hwnd, WM_SETUP_DONE, 1, 0);
}

void schedule_self_cleanup_and_exit() {
  std::wstring self = get_self_exe_path();
  std::wstring dir = std::filesystem::path(self).parent_path().wstring();
  std::wstring cmd = L"cmd.exe /c ping -n 2 127.0.0.1 >nul & del /f /q \"" + self + L"\" & rmdir \"" + dir + L"\"";
  STARTUPINFOW si{};
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESHOWWINDOW;
  si.wShowWindow = SW_HIDE;
  PROCESS_INFORMATION pi{};
  std::vector<wchar_t> mutable_cmd(cmd.begin(), cmd.end());
  mutable_cmd.push_back(L'\0');
  if (CreateProcessW(nullptr, mutable_cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi)) {
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
  }
}

void pick_folder_for_install() {
  IFileOpenDialog* dlg = nullptr;
  if (SUCCEEDED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dlg)))) {
    DWORD opts = 0;
    dlg->GetOptions(&opts);
    dlg->SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM);
    dlg->SetTitle(L"Выберите папку установки MintPy");
    if (SUCCEEDED(dlg->Show(g_st.hwnd))) {
      IShellItem* item = nullptr;
      if (SUCCEEDED(dlg->GetResult(&item))) {
        PWSTR p = nullptr;
        if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &p)) && p) {
          std::filesystem::path chosen(p);
          if (_wcsicmp(chosen.filename().c_str(), L"MintPy") != 0) chosen /= L"MintPy";
          g_st.install_dir = chosen.wstring();
          CoTaskMemFree(p);
          InvalidateRect(g_st.hwnd, nullptr, FALSE);
        }
        item->Release();
      }
    }
    dlg->Release();
  }
}

void draw_checkbox(Gdiplus::Graphics& g, float x, float y, float w, float h, bool checked, bool hover, const std::wstring& label, const Gdiplus::Font& font) {
  float box = S(16.0f);
  float bx = x;
  float by = y + (h - box) * 0.5f;

  Gdiplus::SolidBrush box_bg(checked ? Gdiplus::Color(255, 225, 45, 78)
                                     : Gdiplus::Color(hover ? 44 : 26, 255, 255, 255));
  fill_rounded_rect(g, box_bg, bx, by, box, box, S(5.0f));
  Gdiplus::Pen box_bd(checked ? Gdiplus::Color(255, 255, 130, 155)
                              : Gdiplus::Color(hover ? 120 : 65, 255, 255, 255), S(1.1f));
  draw_rounded_rect(g, box_bd, bx, by, box, box, S(5.0f));

  if (checked) {
    Gdiplus::Pen chk(Gdiplus::Color(255, 255, 255, 255), S(2.0f));
    chk.SetStartCap(Gdiplus::LineCapRound);
    chk.SetEndCap(Gdiplus::LineCapRound);
    chk.SetLineJoin(Gdiplus::LineJoinRound);
    Gdiplus::PointF pts[3] = {
        {bx + S(4.0f), by + S(8.3f)},
        {bx + S(6.8f), by + S(11.3f)},
        {bx + S(12.2f), by + S(5.0f)}
    };
    g.DrawLines(&chk, pts, 3);
  }

  Gdiplus::SolidBrush txt_br(Gdiplus::Color(hover ? 255 : 228, 240, 244, 252));
  Gdiplus::StringFormat sf;
  sf.SetAlignment(Gdiplus::StringAlignmentNear);
  sf.SetLineAlignment(Gdiplus::StringAlignmentCenter);
  g.DrawString(label.c_str(), -1, &font, Gdiplus::RectF(bx + box + S(10.0f), y, w - box - S(12.0f), h), &sf, &txt_br);
}

void draw_vinyl_showcase(Gdiplus::Graphics& g, float x, float y, float w, float h) {
  Gdiplus::SolidBrush card_bg(Gdiplus::Color(150, 18, 21, 33));
  fill_rounded_rect(g, card_bg, x, y, w, h, S(18.0f));
  Gdiplus::Pen card_bd(Gdiplus::Color(36, 255, 255, 255), S(1.0f));
  draw_rounded_rect(g, card_bd, x, y, w, h, S(18.0f));

  float cx = x + w * 0.5f;
  float cy = y + S(114.0f);
  float r = S(66.0f);

  // Outer crimson-mint ambient glow behind spinning vinyl
  Gdiplus::SolidBrush halo(Gdiplus::Color(34, 225, 45, 78));
  g.FillEllipse(&halo, cx - r - S(10.0f), cy - r - S(10.0f), (r + S(10.0f)) * 2.0f, (r + S(10.0f)) * 2.0f);

  // Vinyl disc body
  Gdiplus::LinearGradientBrush disc_bg(Gdiplus::PointF(cx - r, cy - r), Gdiplus::PointF(cx + r, cy + r),
                                       Gdiplus::Color(255, 26, 27, 36), Gdiplus::Color(255, 11, 12, 18));
  g.FillEllipse(&disc_bg, cx - r, cy - r, r * 2.0f, r * 2.0f);

  // Grooves
  Gdiplus::Pen groove_pen(Gdiplus::Color(26, 255, 255, 255), S(0.9f));
  for (float gr : {58.0f, 50.0f, 43.0f, 36.0f}) {
    float sgr = S(gr);
    g.DrawEllipse(&groove_pen, cx - sgr, cy - sgr, sgr * 2.0f, sgr * 2.0f);
  }

  // Rotating specular sheen + embedded MintPy logo inside disc center
  auto st = g.Save();
  g.TranslateTransform(cx, cy);
  g.RotateTransform(g_st.vinyl_angle);

  Gdiplus::SolidBrush sheen(Gdiplus::Color(22, 255, 255, 255));
  g.FillPie(&sheen, -r, -r, r * 2.0f, r * 2.0f, -25.0f, 42.0f);
  g.FillPie(&sheen, -r, -r, r * 2.0f, r * 2.0f, 155.0f, 42.0f);

  float art_r = S(29.0f);
  if (g_st.logo_bmp) {
    Gdiplus::GraphicsPath clip;
    clip.AddEllipse(-art_r, -art_r, art_r * 2.0f, art_r * 2.0f);
    g.SetClip(&clip);
    g.DrawImage(g_st.logo_bmp, -art_r, -art_r, art_r * 2.0f, art_r * 2.0f);
    g.ResetClip();
  } else {
    Gdiplus::SolidBrush lbl(Gdiplus::Color(255, 225, 45, 78));
    g.FillEllipse(&lbl, -art_r, -art_r, art_r * 2.0f, art_r * 2.0f);
  }
  g.Restore(st);

  // Outer vinyl crimson accent ring & center spindle dot
  Gdiplus::Pen rim_pen(Gdiplus::Color(150, 225, 45, 78), S(1.4f));
  float art_r2 = S(29.0f);
  g.DrawEllipse(&rim_pen, cx - art_r2, cy - art_r2, art_r2 * 2.0f, art_r2 * 2.0f);
  Gdiplus::Pen outer_pen(Gdiplus::Color(60, 255, 255, 255), S(1.2f));
  g.DrawEllipse(&outer_pen, cx - r, cy - r, r * 2.0f, r * 2.0f);

  // MintPy title + sub
  Gdiplus::FontFamily ff(L"Segoe UI");
  Gdiplus::Font title_f(&ff, S(16.0f), Gdiplus::FontStyleBold, Gdiplus::UnitPixel);
  Gdiplus::Font sub_f(&ff, S(9.5f), Gdiplus::FontStyleBold, Gdiplus::UnitPixel);
  Gdiplus::StringFormat sf;
  sf.SetAlignment(Gdiplus::StringAlignmentCenter);
  Gdiplus::SolidBrush w_br(Gdiplus::Color(255, 245, 247, 252));
  Gdiplus::SolidBrush m_br(Gdiplus::Color(155, 190, 200, 220));
  g.DrawString(L"MintPy", -1, &title_f, Gdiplus::RectF(x, y + S(196.0f), w, S(24.0f)), &sf, &w_br);
  g.DrawString(L"ZEN AUDIO PLAYER", -1, &sub_f, Gdiplus::RectF(x, y + S(220.0f), w, S(16.0f)), &sf, &m_br);

  // 4 glowing animated EQ visualizer bars at bottom of showcase card
  float eq_x = cx - S(22.0f);
  float eq_base = y + h - S(28.0f);
  for (int i = 0; i < 4; ++i) {
    float wave = 0.45f + 0.55f * std::sin(g_st.eq_phase + static_cast<float>(i) * 1.15f);
    float bh = S(7.0f + 16.0f * wave);
    float bx = eq_x + static_cast<float>(i) * S(12.0f);
    Gdiplus::LinearGradientBrush eq_br(Gdiplus::PointF(bx, eq_base - bh), Gdiplus::PointF(bx, eq_base),
                                      Gdiplus::Color(255, 74, 222, 128), Gdiplus::Color(255, 225, 45, 78));
    fill_rounded_rect(g, eq_br, bx, eq_base - bh, S(6.5f), bh, S(3.2f));
  }
}

void render_window(HDC hdc, int px_w, int px_h) {
  Gdiplus::Bitmap back(px_w, px_h, PixelFormat32bppARGB);
  Gdiplus::Graphics g(&back);
  g.SetSmoothingMode(Gdiplus::SmoothingModeHighQuality);
  g.SetTextRenderingHint(Gdiplus::TextRenderingHintClearTypeGridFit);
  g.SetInterpolationMode(Gdiplus::InterpolationModeHighQualityBicubic);

  float W = static_cast<float>(px_w);
  float H = static_cast<float>(px_h);
  g_st.hit_regions.clear();

  // Deep Zen Obsidian gradient background + radial crimson/mint ambient blooms
  Gdiplus::LinearGradientBrush bg(Gdiplus::PointF(0, 0), Gdiplus::PointF(W, H),
                                  Gdiplus::Color(255, 13, 15, 24), Gdiplus::Color(255, 20, 22, 34));
  fill_rounded_rect(g, bg, 0, 0, W, H, S(20.0f));

  Gdiplus::SolidBrush bloom1(Gdiplus::Color(30, 225, 45, 78));
  g.FillEllipse(&bloom1, W - S(210.0f), -S(90.0f), S(300.0f), S(300.0f));
  Gdiplus::SolidBrush bloom2(Gdiplus::Color(22, 74, 222, 128));
  g.FillEllipse(&bloom2, -S(90.0f), H - S(190.0f), S(260.0f), S(260.0f));

  // Crisp subtle frosted border
  Gdiplus::Pen win_border(Gdiplus::Color(46, 255, 255, 255), S(1.1f));
  draw_rounded_rect(g, win_border, S(0.6f), S(0.6f), W - S(1.2f), H - S(1.2f), S(19.5f));

  Gdiplus::FontFamily ff(L"Segoe UI");
  Gdiplus::Font hdr_f(&ff, S(13.0f), Gdiplus::FontStyleBold, Gdiplus::UnitPixel);
  Gdiplus::Font badge_f(&ff, S(10.5f), Gdiplus::FontStyleBold, Gdiplus::UnitPixel);
  Gdiplus::Font h1_f(&ff, S(20.0f), Gdiplus::FontStyleBold, Gdiplus::UnitPixel);
  Gdiplus::Font body_f(&ff, S(12.5f), Gdiplus::FontStyleRegular, Gdiplus::UnitPixel);
  Gdiplus::Font small_f(&ff, S(11.0f), Gdiplus::FontStyleRegular, Gdiplus::UnitPixel);
  Gdiplus::Font btn_f(&ff, S(13.0f), Gdiplus::FontStyleBold, Gdiplus::UnitPixel);

  // Header brand + logo + version pill
  if (g_st.logo_bmp) {
    g.DrawImage(g_st.logo_bmp, S(20.0f), S(14.0f), S(22.0f), S(22.0f));
  }
  Gdiplus::SolidBrush w_br(Gdiplus::Color(255, 245, 247, 252));
  Gdiplus::SolidBrush muted_br(Gdiplus::Color(180, 186, 196, 214));
  Gdiplus::StringFormat sf_left;
  sf_left.SetAlignment(Gdiplus::StringAlignmentNear);
  sf_left.SetLineAlignment(Gdiplus::StringAlignmentCenter);

  g.DrawString(L"MintPy Setup", -1, &hdr_f, Gdiplus::RectF(S(50.0f), S(12.0f), S(120.0f), S(26.0f)), &sf_left, &w_br);

  // Version pill
  std::wstring ver_pill = std::wstring(L"v") + MINTPY_VERSION_W;
  Gdiplus::SolidBrush pill_bg(Gdiplus::Color(42, 225, 45, 78));
  fill_rounded_rect(g, pill_bg, S(150.0f), S(15.0f), S(52.0f), S(20.0f), S(10.0f));
  Gdiplus::Pen pill_bd(Gdiplus::Color(90, 225, 45, 78), S(1.0f));
  draw_rounded_rect(g, pill_bd, S(150.0f), S(15.0f), S(52.0f), S(20.0f), S(10.0f));
  Gdiplus::StringFormat sf_ctr;
  sf_ctr.SetAlignment(Gdiplus::StringAlignmentCenter);
  sf_ctr.SetLineAlignment(Gdiplus::StringAlignmentCenter);
  Gdiplus::SolidBrush crimson_txt(Gdiplus::Color(255, 255, 130, 155));
  g.DrawString(ver_pill.c_str(), -1, &badge_f, Gdiplus::RectF(S(150.0f), S(15.0f), S(52.0f), S(20.0f)), &sf_ctr, &crimson_txt);

  // Window control buttons (- and x)
  RectFBox min_box{W - S(72.0f), S(12.0f), S(26.0f), S(26.0f)};
  RectFBox cls_box{W - S(40.0f), S(12.0f), S(26.0f), S(26.0f)};
  g_st.hit_regions.push_back({HitId::Minimize, min_box});
  g_st.hit_regions.push_back({HitId::Close, cls_box});

  {
    bool mh = (g_st.hover_id == HitId::Minimize);
    Gdiplus::SolidBrush mb(Gdiplus::Color(mh ? 45 : 22, 255, 255, 255));
    fill_rounded_rect(g, mb, min_box.x, min_box.y, min_box.w, min_box.h, S(13.0f));
    Gdiplus::Pen mp(Gdiplus::Color(225, 235, 240, 250), S(1.5f));
    g.DrawLine(&mp, min_box.x + S(8.0f), min_box.y + S(13.0f), min_box.x + S(18.0f), min_box.y + S(13.0f));

    bool ch = (g_st.hover_id == HitId::Close);
    Gdiplus::SolidBrush cb(ch ? Gdiplus::Color(215, 225, 45, 78) : Gdiplus::Color(22, 255, 255, 255));
    fill_rounded_rect(g, cb, cls_box.x, cls_box.y, cls_box.w, cls_box.h, S(13.0f));
    Gdiplus::Pen cp(Gdiplus::Color(240, 255, 255, 255), S(1.5f));
    cp.SetStartCap(Gdiplus::LineCapRound);
    cp.SetEndCap(Gdiplus::LineCapRound);
    g.DrawLine(&cp, cls_box.x + S(8.5f), cls_box.y + S(8.5f), cls_box.x + S(17.5f), cls_box.y + S(17.5f));
    g.DrawLine(&cp, cls_box.x + S(17.5f), cls_box.y + S(8.5f), cls_box.x + S(8.5f), cls_box.y + S(17.5f));
  }

  // Left player showcase
  draw_vinyl_showcase(g, S(20.0f), S(54.0f), S(204.0f), S(334.0f));

  // Right interactive glass card
  float rx = S(238.0f), ry = S(54.0f), rw = W - rx - S(20.0f), rh = S(334.0f);
  Gdiplus::SolidBrush r_bg(Gdiplus::Color(145, 20, 23, 36));
  fill_rounded_rect(g, r_bg, rx, ry, rw, rh, S(18.0f));
  Gdiplus::Pen r_bd(Gdiplus::Color(36, 255, 255, 255), S(1.0f));
  draw_rounded_rect(g, r_bd, rx, ry, rw, rh, S(18.0f));

  float px = rx + S(22.0f), py = ry + S(20.0f), pw = rw - S(44.0f);

  auto draw_primary_btn = [&](HitId id, const std::wstring& txt, float bx, float by, float bw, float bh, bool mint = false) {
    RectFBox box{bx, by, bw, bh};
    g_st.hit_regions.push_back({id, box});
    bool hov = (g_st.hover_id == id);
    Gdiplus::Color c1 = mint ? Gdiplus::Color(255, 42, 196, 114) : Gdiplus::Color(255, hov ? 242 : 225, hov ? 64 : 45, hov ? 96 : 78);
    Gdiplus::Color c2 = mint ? Gdiplus::Color(255, 22, 138, 86) : Gdiplus::Color(255, hov ? 168 : 145, 24, 52);
    Gdiplus::LinearGradientBrush br(Gdiplus::PointF(bx, by), Gdiplus::PointF(bx + bw, by + bh), c1, c2);
    fill_rounded_rect(g, br, bx, by, bw, bh, S(12.0f));
    Gdiplus::Pen bpen(Gdiplus::Color(hov ? 130 : 80, 255, 255, 255), S(1.0f));
    draw_rounded_rect(g, bpen, bx, by, bw, bh, S(12.0f));
    g.DrawString(txt.c_str(), -1, &btn_f, Gdiplus::RectF(bx, by, bw, bh), &sf_ctr, &w_br);
  };

  auto draw_secondary_btn = [&](HitId id, const std::wstring& txt, float bx, float by, float bw, float bh, const Gdiplus::Font& f) {
    RectFBox box{bx, by, bw, bh};
    g_st.hit_regions.push_back({id, box});
    bool hov = (g_st.hover_id == id);
    Gdiplus::SolidBrush br(Gdiplus::Color(hov ? 48 : 26, 255, 255, 255));
    fill_rounded_rect(g, br, bx, by, bw, bh, S(9.0f));
    Gdiplus::Pen bpen(Gdiplus::Color(hov ? 95 : 50, 255, 255, 255), S(1.0f));
    draw_rounded_rect(g, bpen, bx, by, bw, bh, S(9.0f));
    g.DrawString(txt.c_str(), -1, &f, Gdiplus::RectF(bx, by, bw, bh), &sf_ctr, &w_br);
  };

  if (g_st.page == Page::Welcome) {
    g.DrawString(L"Установка MintPy", -1, &h1_f, Gdiplus::RectF(px, py, pw, S(28.0f)), &sf_left, &w_br);
    g.DrawString(L"Нативный C++20 плеер · Dynamic Island · yt-dlp в комплекте", -1, &small_f,
                 Gdiplus::RectF(px, py + S(29.0f), pw, S(30.0f)), &sf_left, &muted_br);

    g.DrawString(L"Папка установки", -1, &small_f, Gdiplus::RectF(px, py + S(72.0f), pw, S(18.0f)), &sf_left, &muted_br);

    float path_y = py + S(94.0f), browse_w = S(78.0f), path_w = pw - browse_w - S(8.0f);
    Gdiplus::SolidBrush p_bg(Gdiplus::Color(150, 10, 12, 20));
    fill_rounded_rect(g, p_bg, px, path_y, path_w, S(34.0f), S(9.0f));
    Gdiplus::Pen p_bd(Gdiplus::Color(40, 255, 255, 255), S(1.0f));
    draw_rounded_rect(g, p_bd, px, path_y, path_w, S(34.0f), S(9.0f));

    Gdiplus::StringFormat sf_trim;
    sf_trim.SetAlignment(Gdiplus::StringAlignmentNear);
    sf_trim.SetLineAlignment(Gdiplus::StringAlignmentCenter);
    sf_trim.SetTrimming(Gdiplus::StringTrimmingEllipsisPath);
    sf_trim.SetFormatFlags(Gdiplus::StringFormatFlagsNoWrap);
    g.DrawString(g_st.install_dir.c_str(), -1, &small_f,
                 Gdiplus::RectF(px + S(10.0f), path_y, path_w - S(18.0f), S(34.0f)), &sf_trim, &w_br);

    draw_secondary_btn(HitId::Browse, L"Обзор…", px + path_w + S(8.0f), path_y, browse_w, S(34.0f), small_f);

    RectFBox c1{px, py + S(146.0f), pw, S(26.0f)};
    RectFBox c2{px, py + S(178.0f), pw, S(26.0f)};
    g_st.hit_regions.push_back({HitId::CheckDesktop, c1});
    g_st.hit_regions.push_back({HitId::CheckStartMenu, c2});
    draw_checkbox(g, c1.x, c1.y, c1.w, c1.h, g_st.opt_desktop_shortcut, g_st.hover_id == HitId::CheckDesktop,
                  L"Создать ярлык на рабочем столе", body_f);
    draw_checkbox(g, c2.x, c2.y, c2.w, c2.h, g_st.opt_startmenu_shortcut, g_st.hover_id == HitId::CheckStartMenu,
                  L"Создать ярлык в меню «Пуск»", body_f);

    draw_primary_btn(HitId::PrimaryAction, L"Установить MintPy", px, ry + rh - S(62.0f), pw, S(42.0f));
  } else if (g_st.page == Page::Installing || g_st.page == Page::Uninstalling) {
    bool is_uninst = (g_st.page == Page::Uninstalling);
    g.DrawString(is_uninst ? L"Удаление MintPy…" : L"Устанавливаем MintPy…", -1, &h1_f,
                 Gdiplus::RectF(px, py, pw, S(28.0f)), &sf_left, &w_br);

    int pct = g_st.progress_pct.load();
    std::wstring st = get_status();
    g.DrawString(st.c_str(), -1, &body_f, Gdiplus::RectF(px, py + S(38.0f), pw - S(48.0f), S(22.0f)), &sf_left, &muted_br);
    Gdiplus::StringFormat sf_right;
    sf_right.SetAlignment(Gdiplus::StringAlignmentFar);
    sf_right.SetLineAlignment(Gdiplus::StringAlignmentCenter);
    std::wstring pct_str = std::to_wstring(pct) + L"%";
    g.DrawString(pct_str.c_str(), -1, &hdr_f, Gdiplus::RectF(px + pw - S(52.0f), py + S(38.0f), S(52.0f), S(22.0f)), &sf_right, &w_br);

    // MintPy signature seek-bar progress
    float bar_y = py + S(74.0f), bar_h = S(8.0f);
    Gdiplus::SolidBrush track_bg(Gdiplus::Color(40, 255, 255, 255));
    fill_rounded_rect(g, track_bg, px, bar_y, pw, bar_h, S(4.0f));
    float fill_w = std::max(S(10.0f), pw * (static_cast<float>(pct) / 100.0f));
    Gdiplus::LinearGradientBrush fill_br(Gdiplus::PointF(px, bar_y), Gdiplus::PointF(px + fill_w, bar_y),
                                         Gdiplus::Color(255, 74, 222, 128), Gdiplus::Color(255, 225, 45, 78));
    fill_rounded_rect(g, fill_br, px, bar_y, fill_w, bar_h, S(4.0f));
    float knob_r = S(6.0f), kx = px + fill_w;
    Gdiplus::SolidBrush knob_w(Gdiplus::Color(255, 255, 255, 255));
    g.FillEllipse(&knob_w, kx - knob_r, bar_y + bar_h * 0.5f - knob_r, knob_r * 2.0f, knob_r * 2.0f);
    Gdiplus::Pen knob_ring(Gdiplus::Color(255, 225, 45, 78), S(2.0f));
    g.DrawEllipse(&knob_ring, kx - knob_r, bar_y + bar_h * 0.5f - knob_r, knob_r * 2.0f, knob_r * 2.0f);

    const wchar_t* steps_inst[3] = {
        L"Остановка прежней версии",
        L"Распаковка плеера, тем и yt-dlp.exe",
        L"Ярлыки и регистрация в Windows"
    };
    const wchar_t* steps_uninst[3] = {
        L"Остановка запущенного плеера",
        L"Удаление ярлыков и записей Windows",
        L"Очистка программных файлов"
    };
    int cur_step = g_st.active_step.load();
    for (int i = 0; i < 3; ++i) {
      float sy = py + S(114.0f) + static_cast<float>(i) * S(34.0f);
      bool done = (cur_step > i);
      bool active = (cur_step == i);
      float dot = S(10.0f);
      Gdiplus::SolidBrush d_br(done ? Gdiplus::Color(255, 74, 222, 128)
                                    : (active ? Gdiplus::Color(255, 225, 45, 78) : Gdiplus::Color(45, 255, 255, 255)));
      g.FillEllipse(&d_br, px + S(2.0f), sy + S(6.0f), dot, dot);
      Gdiplus::SolidBrush t_br(done || active ? Gdiplus::Color(245, 240, 244, 252) : Gdiplus::Color(115, 180, 190, 210));
      g.DrawString(is_uninst ? steps_uninst[i] : steps_inst[i], -1, &body_f,
                   Gdiplus::RectF(px + S(20.0f), sy, pw - S(20.0f), S(22.0f)), &sf_left, &t_br);
    }
  } else if (g_st.page == Page::Finished || g_st.page == Page::UninstallDone) {
    bool is_uninst = (g_st.page == Page::UninstallDone);
    float cr = S(22.0f);
    Gdiplus::SolidBrush ok_bg(Gdiplus::Color(40, 74, 222, 128));
    g.FillEllipse(&ok_bg, px, py, cr * 2.0f, cr * 2.0f);
    Gdiplus::Pen ok_bd(Gdiplus::Color(255, 74, 222, 128), S(2.0f));
    g.DrawEllipse(&ok_bd, px, py, cr * 2.0f, cr * 2.0f);
    Gdiplus::Pen ok_chk(Gdiplus::Color(255, 110, 245, 165), S(2.6f));
    ok_chk.SetStartCap(Gdiplus::LineCapRound);
    ok_chk.SetEndCap(Gdiplus::LineCapRound);
    ok_chk.SetLineJoin(Gdiplus::LineJoinRound);
    Gdiplus::PointF pts[3] = {
        {px + S(13.0f), py + S(22.5f)},
        {px + S(19.5f), py + S(29.0f)},
        {px + S(31.5f), py + S(16.0f)}
    };
    g.DrawLines(&ok_chk, pts, 3);

    g.DrawString(is_uninst ? L"MintPy удалён" : L"MintPy успешно установлен!", -1, &h1_f,
                 Gdiplus::RectF(px, py + S(58.0f), pw, S(30.0f)), &sf_left, &w_br);
    std::wstring sub = is_uninst
                           ? L"Файлы приложения удалены. Ваши избранные треки, плейлисты и кэш сохранены."
                           : L"Встроенный движок yt-dlp уже готов — вся музыка работает сразу из коробки.";
    g.DrawString(sub.c_str(), -1, &body_f, Gdiplus::RectF(px, py + S(92.0f), pw, S(54.0f)), &sf_left, &muted_br);

    if (!is_uninst) {
      RectFBox c_launch{px, py + S(162.0f), pw, S(28.0f)};
      g_st.hit_regions.push_back({HitId::CheckLaunch, c_launch});
      draw_checkbox(g, c_launch.x, c_launch.y, c_launch.w, c_launch.h, g_st.opt_launch_after,
                    g_st.hover_id == HitId::CheckLaunch, L"Запустить MintPy", body_f);
    }

    draw_primary_btn(HitId::PrimaryAction, is_uninst ? L"Закрыть" : L"Готово", px, ry + rh - S(62.0f), pw, S(42.0f), true);
  } else if (g_st.page == Page::UninstallConfirm) {
    g.DrawString(L"Удаление MintPy", -1, &h1_f, Gdiplus::RectF(px, py, pw, S(30.0f)), &sf_left, &w_br);
    std::wstring msg = L"Удалить программу из папки:\n" + g_st.install_dir +
                       L"\n\nВаши избранные треки и плейлисты в профиле останутся нетронутыми.";
    g.DrawString(msg.c_str(), -1, &body_f, Gdiplus::RectF(px, py + S(42.0f), pw, S(110.0f)), &sf_left, &muted_br);

    float half = (pw - S(10.0f)) * 0.5f;
    draw_secondary_btn(HitId::SecondaryAction, L"Отмена", px, ry + rh - S(62.0f), half, S(42.0f), btn_f);
    draw_primary_btn(HitId::PrimaryAction, L"Удалить MintPy", px + half + S(10.0f), ry + rh - S(62.0f), half, S(42.0f));
  } else if (g_st.page == Page::Error) {
    g.DrawString(L"Ошибка установки", -1, &h1_f, Gdiplus::RectF(px, py, pw, S(30.0f)), &sf_left, &crimson_txt);
    g.DrawString(g_st.error_text.c_str(), -1, &body_f, Gdiplus::RectF(px, py + S(42.0f), pw, S(140.0f)), &sf_left, &w_br);
    draw_primary_btn(HitId::PrimaryAction, L"Закрыть", px, ry + rh - S(62.0f), pw, S(42.0f));
  }

  Gdiplus::Graphics front(hdc);
  front.DrawImage(&back, 0, 0);
}

HitId hit_test_point(float x, float y) {
  for (auto it = g_st.hit_regions.rbegin(); it != g_st.hit_regions.rend(); ++it) {
    if (it->box.contains(x, y)) return it->id;
  }
  return HitId::None;
}

void apply_rounded_region(HWND hwnd, int w, int h) {
  DWORD corners = 2;  // DWMWCP_ROUND on Windows 11
  DwmSetWindowAttribute(hwnd, 33, &corners, sizeof(corners));
  int rad = static_cast<int>(S(20.0f));
  HRGN rgn = CreateRoundRectRgn(0, 0, w + 1, h + 1, rad * 2, rad * 2);
  SetWindowRgn(hwnd, rgn, TRUE);
}

LRESULT CALLBACK SetupWndProc(HWND hwnd, UINT uMsg, WPARAM wParam, LPARAM lParam) {
  switch (uMsg) {
    case WM_CREATE: {
      UINT dpi = GetDpiForWindow(hwnd);
      g_st.dpi_scale = dpi ? static_cast<float>(dpi) / 96.0f : 1.0f;
      RECT rc{};
      GetClientRect(hwnd, &rc);
      apply_rounded_region(hwnd, rc.right - rc.left, rc.bottom - rc.top);
      SetTimer(hwnd, kAnimTimerId, 33, nullptr);
      return 0;
    }

    case WM_TIMER:
      if (wParam == kAnimTimerId) {
        float speed = (g_st.page == Page::Installing || g_st.page == Page::Uninstalling) ? 3.2f : 0.75f;
        g_st.vinyl_angle += speed;
        if (g_st.vinyl_angle >= 360.0f) g_st.vinyl_angle -= 360.0f;
        g_st.eq_phase += (g_st.page == Page::Installing) ? 0.22f : 0.10f;
        InvalidateRect(hwnd, nullptr, FALSE);
      }
      return 0;

    case WM_MOUSEMOVE: {
      TRACKMOUSEEVENT tme{sizeof(tme), TME_LEAVE, hwnd, 0};
      TrackMouseEvent(&tme);
      float x = static_cast<float>(GET_X_LPARAM(lParam));
      float y = static_cast<float>(GET_Y_LPARAM(lParam));
      HitId nh = hit_test_point(x, y);
      if (nh != g_st.hover_id) {
        g_st.hover_id = nh;
        InvalidateRect(hwnd, nullptr, FALSE);
      }
      SetCursor(LoadCursorW(nullptr, nh != HitId::None ? IDC_HAND : IDC_ARROW));
      return 0;
    }

    case WM_MOUSELEAVE:
      if (g_st.hover_id != HitId::None) {
        g_st.hover_id = HitId::None;
        InvalidateRect(hwnd, nullptr, FALSE);
      }
      return 0;

    case WM_LBUTTONDOWN: {
      float x = static_cast<float>(GET_X_LPARAM(lParam));
      float y = static_cast<float>(GET_Y_LPARAM(lParam));
      HitId hit = hit_test_point(x, y);
      if (hit == HitId::Close) {
        if (g_st.page != Page::Installing && g_st.page != Page::Uninstalling) DestroyWindow(hwnd);
        return 0;
      }
      if (hit == HitId::Minimize) {
        ShowWindow(hwnd, SW_MINIMIZE);
        return 0;
      }
      if (hit == HitId::None) {
        ReleaseCapture();
        SendMessageW(hwnd, WM_SYSCOMMAND, SC_MOVE | HTCAPTION, 0);
        return 0;
      }
      if (hit == HitId::Browse && g_st.page == Page::Welcome) {
        pick_folder_for_install();
      } else if (hit == HitId::CheckDesktop && g_st.page == Page::Welcome) {
        g_st.opt_desktop_shortcut = !g_st.opt_desktop_shortcut;
        InvalidateRect(hwnd, nullptr, FALSE);
      } else if (hit == HitId::CheckStartMenu && g_st.page == Page::Welcome) {
        g_st.opt_startmenu_shortcut = !g_st.opt_startmenu_shortcut;
        InvalidateRect(hwnd, nullptr, FALSE);
      } else if (hit == HitId::CheckLaunch && g_st.page == Page::Finished) {
        g_st.opt_launch_after = !g_st.opt_launch_after;
        InvalidateRect(hwnd, nullptr, FALSE);
      } else if (hit == HitId::SecondaryAction && g_st.page == Page::UninstallConfirm) {
        DestroyWindow(hwnd);
      } else if (hit == HitId::PrimaryAction) {
        if (g_st.page == Page::Welcome) {
          g_st.page = Page::Installing;
          g_st.progress_pct.store(4);
          g_st.active_step.store(0);
          InvalidateRect(hwnd, nullptr, FALSE);
          std::thread(run_install_worker, g_st.install_dir, g_st.opt_desktop_shortcut, g_st.opt_startmenu_shortcut).detach();
        } else if (g_st.page == Page::Finished) {
          if (g_st.opt_launch_after) {
            std::wstring exe = (std::filesystem::path(g_st.install_dir) / L"MintPy-Native.exe").wstring();
            ShellExecuteW(nullptr, L"open", exe.c_str(), nullptr, g_st.install_dir.c_str(), SW_SHOWNORMAL);
          }
          DestroyWindow(hwnd);
        } else if (g_st.page == Page::UninstallConfirm) {
          g_st.page = Page::Uninstalling;
          g_st.progress_pct.store(5);
          g_st.active_step.store(0);
          InvalidateRect(hwnd, nullptr, FALSE);
          std::thread(run_uninstall_worker, g_st.install_dir).detach();
        } else if (g_st.page == Page::UninstallDone) {
          schedule_self_cleanup_and_exit();
          DestroyWindow(hwnd);
        } else if (g_st.page == Page::Error) {
          DestroyWindow(hwnd);
        }
      }
      return 0;
    }

    case WM_SETUP_DONE:
      if (wParam == 1) {
        g_st.page = g_st.uninstall_mode ? Page::UninstallDone : Page::Finished;
      } else {
        g_st.page = Page::Error;
      }
      InvalidateRect(hwnd, nullptr, FALSE);
      return 0;

    case WM_ERASEBKGND:
      return 1;

    case WM_PAINT: {
      PAINTSTRUCT ps{};
      HDC hdc = BeginPaint(hwnd, &ps);
      RECT rc{};
      GetClientRect(hwnd, &rc);
      render_window(hdc, rc.right - rc.left, rc.bottom - rc.top);
      EndPaint(hwnd, &ps);
      return 0;
    }

    case WM_DESTROY:
      KillTimer(hwnd, kAnimTimerId);
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(hwnd, uMsg, wParam, lParam);
}

}  // namespace

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE, PWSTR, int nCmdShow) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

  Gdiplus::GdiplusStartupInput gpIn;
  ULONG_PTR gpToken = 0;
  Gdiplus::GdiplusStartup(&gpToken, &gpIn, nullptr);

  std::wstring raw_cmd(GetCommandLineW());
  if (raw_cmd.find(L"--uninstall") != std::wstring::npos) {
    g_st.uninstall_mode = true;
    g_st.page = Page::UninstallConfirm;
    g_st.install_dir = std::filesystem::path(get_self_exe_path()).parent_path().wstring();
  } else {
    g_st.install_dir = default_install_dir();
  }

  g_st.logo_bmp = load_png_from_rcdata(hInstance, 101);

  WNDCLASSEXW wc{};
  wc.cbSize = sizeof(wc);
  wc.lpfnWndProc = SetupWndProc;
  wc.hInstance = hInstance;
  wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  wc.hIcon = LoadIconW(hInstance, MAKEINTRESOURCEW(1));
  wc.hIconSm = LoadIconW(hInstance, MAKEINTRESOURCEW(1));
  wc.lpszClassName = kSetupWindowClass;
  RegisterClassExW(&wc);

  HDC screen = GetDC(nullptr);
  int sys_dpi = screen ? GetDeviceCaps(screen, LOGPIXELSX) : 96;
  if (screen) ReleaseDC(nullptr, screen);
  float scale = sys_dpi > 0 ? static_cast<float>(sys_dpi) / 96.0f : 1.0f;

  int w_px = static_cast<int>(std::lround(kWinDipW * scale));
  int h_px = static_cast<int>(std::lround(kWinDipH * scale));
  int sx = (GetSystemMetrics(SM_CXSCREEN) - w_px) / 2;
  int sy = (GetSystemMetrics(SM_CYSCREEN) - h_px) / 2;

  HWND hwnd = CreateWindowExW(
      WS_EX_APPWINDOW,
      kSetupWindowClass,
      L"MintPy Setup",
      WS_POPUP | WS_MINIMIZEBOX | WS_SYSMENU,
      sx, sy, w_px, h_px,
      nullptr, nullptr, hInstance, nullptr);
  g_st.hwnd = hwnd;

  BOOL dark = TRUE;
  DwmSetWindowAttribute(hwnd, 20, &dark, sizeof(dark));

  ShowWindow(hwnd, nCmdShow);
  UpdateWindow(hwnd);

  MSG msg{};
  while (GetMessageW(&msg, nullptr, 0, 0)) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }

  delete g_st.logo_bmp;
  Gdiplus::GdiplusShutdown(gpToken);
  CoUninitialize();
  return 0;
}
