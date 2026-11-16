; ============================================================================
; NSIS 自定义安装/卸载脚本（electron-builder include）
;
; 1) customCheckAppRunning：安装/卸载前检测应用是否运行，提示确认后自动关闭。
;    一个钩子同时覆盖安装与卸载（模板 CHECK_APP_RUNNING 在 installSection 与
;    un.checkAppRunning 两处展开），取代旧 customInit（静默 taskkill）与
;    customUnInit（重复弹窗）。检测用 nsProcess 而非模板 FIND_PROCESS——
;    后者 per-user 分支的 %SYSTEMROOT% 不会被 nsExec 展开，永远返回 error。
; 2) customPageAfterChangeDir：安装目录页之后追加「用户数据目录」选择页——
;    设置/语音历史/事项/录音等全部用户数据的存放位置，默认 %APPDATA%\Tianlai，
;    写入 HKCU\Software\Tianlai\DataDir（主进程启动读取并 setPath userData）。
; 3) customInstall：写安装信息注册表（静默升级流程探测用，原有逻辑保留）；
;    固化 DataDir（静默安装未过页面时沿用注册表旧值或默认值），并在
;    自定义目录 ≠ 默认目录且默认目录有数据、目标为空时 robocopy /E /MOVE
;    整树迁移（退出码 ≥8 仅记录不阻断，应用侧 main.ts 启动迁移兜底）。
; 4) customUninstallPage + un.dataOptionsPage / un.dataOptionsLeave：
;    卸载界面追加「用户数据」选择页，分别勾选是否删除缓存数据 / 录音文件；
;    数据根目录读注册表 DataDir（缺省回退 %APPDATA%\Tianlai），
;    录音固定 <数据目录>\voice-recordings（不再支持单独自定义）。
;    勾「删除缓存数据」时旧默认目录 %APPDATA%\Tianlai 的迁移残留一并清理；
;    删除后目录仍在（瞬时文件占用）时延时重试一次；注册表清理在本页尾部收口
;    （时序陷阱见 customUnInstall 注释——本页在 INSTFILES 之后才显示）。
; 5) customUnInstall：安装目录兜底重删（模板瞬时占用残留）+ 静默卸载时注册表清理
;    + 安装目录兜底重删（section 开头的 RMDir /r 遇瞬时占用跳过失败项）
;    + 注册表清理（仅静默卸载；非静默由数据页尾部/Abort 分支/onUserAbort 收口，
;      原 customUnInstallExtra 钩子在 app-builder-lib 24.x 没有展开点、从未执行，
;      已合并到此处）。
;
; 注意：本文件被插入在 installer.nsi 模板之前，所需头文件需自行 include；
; customCheckAppRunning 会在安装/卸载两处分别展开，内部禁用标签，
; 只用 LogicLib 与相对跳转。
; ============================================================================

!include LogicLib.nsh
!include "nsDialogs.nsh"
!ifndef nsProcess::FindProcess
  !include "nsProcess.nsh"
!endif

; 用户数据根目录（默认值），与 src/main/appConstants.ts 的 APP_NAME 保持一致（%APPDATA%\Tianlai）
!define TIANLAI_APPDATA "$APPDATA\Tianlai"

; ---------------- 运行中检测：提示确认后自动关闭（安装与卸载共用） ----------------
!macro customCheckAppRunning
  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
  ${If} $R0 == 0
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION|MB_TOPMOST \
      "天籁正在运行中，继续前需要先关闭程序。$\n$\n点击「确定」自动关闭程序并继续，点击「取消」退出本次操作。" \
      /SD IDOK IDOK +2
    Quit
    DetailPrint `正在关闭 ${PRODUCT_NAME}...`
    nsExec::ExecToLog 'taskkill /IM "${APP_EXECUTABLE_FILENAME}" /F /T'
    Pop $R0
    Sleep 1500
    ; 兜底复杀一次（仍无法关闭时由后续文件占用错误兜底）
    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    ${If} $R0 == 0
      nsExec::ExecToLog 'taskkill /IM "${APP_EXECUTABLE_FILENAME}" /F /T'
      Pop $R0
      Sleep 1500
    ${EndIf}
  ${EndIf}
!macroend

; ---------------- 安装：用户数据目录选择页（安装目录页之后、安装前） ----------------
; 仅主安装器趟定义（BUILD_UNINSTALLER 趟无展开点，避免 makensis 6020 未引用警告）
!ifndef BUILD_UNINSTALLER
Var DataDirCtl
Var DataDir

; electron-builder assistedInstaller.nsh 预留挂钩：目录页与 INSTFILES 之间插入本页
!macro customPageAfterChangeDir
  Page custom dataDirPage dataDirLeave
!macroend

; 预填：注册表已有 DataDir 优先（重装/升级记忆上次选择），缺省默认目录
Function dataDirPage
  StrCpy $DataDir ""
  ReadRegStr $0 HKCU "Software\Tianlai" "DataDir"
  ${If} $0 != ""
    StrCpy $DataDir $0
  ${Else}
    StrCpy $DataDir "${TIANLAI_APPDATA}"
  ${EndIf}

  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 0 100% 24u "用户数据目录（设置、语音历史、事项、录音等均存储于此）："
  Pop $0
  ${NSD_CreateText} 0 30u -64u 14u $DataDir
  Pop $DataDirCtl
  ${NSD_CreateButton} -56u 28u 56u 16u "浏览(&B)..."
  Pop $1
  ${NSD_OnClick} $1 dataDirBrowse

  nsDialogs::Show
FunctionEnd

Function dataDirBrowse
  nsDialogs::SelectFolderDialog "选择用户数据目录" ""
  Pop $0
  ${If} $0 != "error"
    ${NSD_SetText} $DataDirCtl $0
  ${EndIf}
FunctionEnd

Function dataDirLeave
  ${NSD_GetText} $DataDirCtl $DataDir
  ; 去掉结尾反斜杠（盘符根目录 "X:\" 除外），便于与默认目录比对
  StrCpy $9 $DataDir "" -1
  ${If} $9 == "\"
    StrCpy $8 $DataDir 2
    StrCpy $9 $8 "" -1
    ${If} $9 != ":"
      StrCpy $DataDir $DataDir -1
    ${EndIf}
  ${EndIf}

  ${If} $DataDir == ""
    MessageBox MB_OK|MB_ICONSTOP "用户数据目录不能为空。"
    Abort
  ${EndIf}

  ; 可写探测（目标盘只读/无权限时留在本页，不动任何数据）
  CreateDirectory "$DataDir"
  ClearErrors
  FileOpen $0 "$DataDir\.tianlai-setup-probe" w
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "无法写入目录：$\n$DataDir$\n$\n请重新选择用户数据目录。"
    Abort
  ${EndIf}
  FileClose $0
  Delete "$DataDir\.tianlai-setup-probe"
FunctionEnd
!endif

; ---------------- 安装：写安装信息注册表 + 用户数据目录固化/迁移 ----------------
!macro customInstall
  ; 写入安装信息到注册表（供静默升级流程探测安装目录与版本）
  WriteRegStr HKCU "Software\Tianlai" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Tianlai" "Version" "${VERSION}"
  WriteRegStr HKCU "Software\Tianlai" "Uninstaller" "$INSTDIR\Uninstall ${PRODUCT_FILENAME}.exe"

  ; 用户数据目录固化：页面未经过（静默安装）时沿用注册表旧值或默认目录
  ${If} $DataDir == ""
    ReadRegStr $0 HKCU "Software\Tianlai" "DataDir"
    ${If} $0 != ""
      StrCpy $DataDir $0
    ${Else}
      StrCpy $DataDir "${TIANLAI_APPDATA}"
    ${EndIf}
  ${EndIf}
  WriteRegStr HKCU "Software\Tianlai" "DataDir" "$DataDir"

  ; 用户数据迁移：自定义目录 ≠ 默认目录，且默认目录已有数据、目标目录为空
  ; → robocopy /E /MOVE 整树搬迁（≥8 为失败：仅记录日志不阻断安装，
  ;   应用侧 main.ts 启动迁移会兜底重试）
  ${If} $DataDir != "${TIANLAI_APPDATA}"
    ${AndIf} ${FileExists} "${TIANLAI_APPDATA}\*.*"
    ${AndUnless} ${FileExists} "$DataDir\*.*"
    DetailPrint `迁移用户数据：${TIANLAI_APPDATA} -> $DataDir`
    nsExec::ExecToLog `robocopy "${TIANLAI_APPDATA}" "$DataDir" /E /MOVE /R:2 /W:1 /NFL /NDL /NJH /NJS /NP`
    Pop $0
    ${If} $0 >= 8
      DetailPrint `用户数据迁移失败（robocopy 退出码 $0），将由应用启动时重试`
    ${EndIf}
  ${EndIf}

  ; 首次安装时初始化 clientId 占位（应用首次运行后由主进程覆写真实值，
  ; 供卸载上报使用——卸载时应用已退出，无法再向它查询）
  ReadRegStr $0 HKCU "Software\Tianlai" "ClientId"
  ${If} $0 == ""
    WriteRegStr HKCU "Software\Tianlai" "ClientId" ""
  ${EndIf}
!macroend

; ---------------- 卸载：用户数据选择页 ----------------
!macro customUninstallPage
  UninstPage custom un.dataOptionsPage un.dataOptionsLeave
!macroend

; un.* 函数仅存在于卸载器编译趟（BUILD_UNINSTALLER），主安装器趟没有展开点，
; 否则触发 makensis 6020 未引用警告（-WX 拦截）
!ifdef BUILD_UNINSTALLER
Var UnCacheCtl
Var UnRecCtl
Var UnDeleteCache
Var UnDeleteRecordings
Var UnDataDir
Function un.dataOptionsPage
  ; 数据根目录：注册表 DataDir（安装页写入）优先，缺省回退默认目录
  StrCpy $UnDataDir ""
  ReadRegStr $UnDataDir HKCU "Software\Tianlai" "DataDir"
  ${If} $UnDataDir == ""
    StrCpy $UnDataDir "${TIANLAI_APPDATA}"
  ${EndIf}

  ; 从未运行过应用（无用户数据）时跳过本页；数据页是本趟最后一个注册表消费方，
  ; 跳过时 leave 不会执行，注册表清理在此兜底
  ${IfNot} ${FileExists} "$UnDataDir"
    DeleteRegKey HKCU "Software\Tianlai"
    Abort
  ${EndIf}

  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 0 100% 12u "请选择要一并删除的用户数据（均不勾选则全部保留）："
  Pop $0
  ${NSD_CreateCheckbox} 0 24u 100% 12u "删除缓存数据（设置、语音历史、事项、智能体会话等）"
  Pop $UnCacheCtl
  ${NSD_CreateCheckbox} 0 44u 100% 12u "删除录音文件"
  Pop $UnRecCtl

  nsDialogs::Show
FunctionEnd

Function un.dataOptionsLeave
  ${NSD_GetState} $UnCacheCtl $UnDeleteCache
  ${NSD_GetState} $UnRecCtl $UnDeleteRecordings

  ; 数据根目录解析（与页面同法；页面被跳过时此处兜底取默认值）
  StrCpy $UnDataDir ""
  ReadRegStr $UnDataDir HKCU "Software\Tianlai" "DataDir"
  ${If} $UnDataDir == ""
    StrCpy $UnDataDir "${TIANLAI_APPDATA}"
  ${EndIf}

  ; 删除缓存数据：清理数据目录下除录音目录以外的全部内容
  ${If} $UnDeleteCache == 1
    FindFirst $1 $2 "$UnDataDir\*"
    un_cache_loop:
      StrCmp $2 "" un_cache_done
      StrCmp $2 "." un_cache_next
      StrCmp $2 ".." un_cache_next
      StrCmp $2 "voice-recordings" un_cache_next
      IfFileExists "$UnDataDir\$2\*.*" un_cache_dir un_cache_file
      un_cache_dir:
        RMDir /r "$UnDataDir\$2"
        Goto un_cache_next
      un_cache_file:
        Delete "$UnDataDir\$2"
      un_cache_next:
      FindNext $1 $2
      Goto un_cache_loop
    un_cache_done:
    FindClose $1
  ${EndIf}

  ; 删除录音文件：录音固定在数据目录下的 voice-recordings（不再单独自定义）
  ${If} $UnDeleteRecordings == 1
    RMDir /r "$UnDataDir\voice-recordings"
  ${EndIf}

  ; 旧默认目录残留一并清理：改选自定义数据目录的安装，迁移时被占用的文件
  ; （如孤儿 python.exe 锁着的 runtimes）会留在 %APPDATA%\Tianlai——同为本应用
  ; 用户数据，勾了「删除缓存数据」即整树清掉（DataDir 即默认目录时为同一目录，幂等）
  ${If} $UnDeleteCache == 1
  ${AndIf} $UnDataDir != "${TIANLAI_APPDATA}"
    RMDir /r "${TIANLAI_APPDATA}"
  ${EndIf}

  ; 数据删完后尝试移除空的数据根目录（RMDir 仅删除空目录，录音保留时不会误删）。
  ; 删除后目录仍在（文件被孤儿进程/杀毒瞬时锁定，RMDir /r 跳过失败项）时，
  ; 稍候重试一次覆盖瞬时占用
  ${If} $UnDeleteCache == 1
  ${OrIf} $UnDeleteRecordings == 1
    RMDir "$UnDataDir"
    ${If} ${FileExists} "$UnDataDir"
      Sleep 1500
      RMDir /r "$UnDataDir"
    ${EndIf}
  ${EndIf}

  ; 注册表清理收口（本页是 DataDir 最后消费方；customUnInstall 里的清理
  ; 已因时序问题移走，见其注释）。注：数据页直接关窗（不点下一步）时本函数
  ; 不执行、键残留——无法挂 un.onUserAbort 兜底：该回调被 MUI 内部独占
  ; （MUI_FUNCTION_UNABORTWARNING），重复定义直接编译失败；残留键下次安装
  ; customInstall 全量覆写，无实质危害
  DeleteRegKey HKCU "Software\Tianlai"
FunctionEnd
!endif

; ---------------- 卸载完成：清理 ----------------
!macro customUnInstall

  ; 安装目录兜底重删：模板的 RMDir /r $INSTDIR 在 section 开头执行，遇瞬时占用
  ; （杀毒扫描大文件/孤儿进程锁文件）会跳过失败项——实测 app.asar 与
  ; mingit\usr\bin\bash.exe 残留致整个 resources 目录删不净。此处已过数秒，
  ; 瞬时占用大概率已释放，再整树删一次（行为与模板同款，幂等）
  RMDir /r "$INSTDIR"

  ; 注册表清理时序陷阱：此处 DeleteRegKey 会把「用户数据」选择页（INSTFILES
  ; 之后才显示）要读的 DataDir 提前删掉——页面读空回退 %APPDATA%\Tianlai，
  ; 删错目录（实测自定义 E:\Tianlai-data 完好、C 盘旧默认目录被清）。故非静默
  ; 卸载（有数据选择页）时此处不删，清理移至：un.dataOptionsLeave 尾部（正常
  ; 流）/ un.dataOptionsPage 无数据 Abort 分支 / un.onUserAbort（中途取消）；
  ; 静默卸载（/S 跳过全部自定义页）保留在此
  ${If} ${Silent}
    DeleteRegKey HKCU "Software\Tianlai"
  ${EndIf}
!macroend
