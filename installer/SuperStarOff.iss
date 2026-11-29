; SuperStarOff Windows Installer Script
; 慧眼去星 Windows 安装包配置
; 
; 使用 Inno Setup 编译此脚本生成安装程序
; 下载 Inno Setup: https://jrsoftware.org/isinfo.php

#define MyAppName "SuperStarOff"
#define MyAppNameCN "慧眼去星"
; CI 可用 ISCC /DMyAppVersion=x.y.z 覆盖；本地构建使用下面的默认值
#ifndef MyAppVersion
  #define MyAppVersion "1.1.4"
#endif
#define MyAppPublisher "James Zhen Yu"
#define MyAppURL "https://www.youtube.com/@JamesZhenYu"
#define MyAppExeName "superstaroff.exe"

[Setup]
; 应用信息
AppId={{8F5E7A3B-9C2D-4E1F-A8B6-7D4C3E2F1A0B}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppNameCN} v{#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}

; 安装目录
DefaultDirName={autopf}\{#MyAppName}
DefaultGroupName={#MyAppNameCN}
DisableProgramGroupPage=yes

; 输出设置
OutputDir=..\installer_output
OutputBaseFilename=SuperStarOff-Installer-v{#MyAppVersion}
Compression=lzma2
SolidCompression=yes

; 权限设置
; 必须以管理员安装：插件要写入 Program Files\Adobe\...\Presets\Scripts，
; 允许"仅为我安装"会导致插件复制静默失败、PS 菜单里看不到慧眼去星
PrivilegesRequired=admin

; 界面设置
WizardStyle=modern
; UninstallDisplayIcon={app}\{#MyAppExeName}

; 许可证和信息页面（可选）
; LicenseFile=LICENSE.txt
InfoBeforeFile=installer_welcome.txt

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
english.BeveledLabel=SuperStarOff - AI Star Removal Tool

[Files]
; 主程序和依赖 - 从 PyInstaller dist 目录复制
Source: "..\dist\superstaroff\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

; JSX 脚本
Source: "..\src\慧眼去星.jsx"; DestDir: "{app}\scripts"; Flags: ignoreversion

; Batch 脚本
Source: "install_to_photoshop.bat"; DestDir: "{app}\scripts"; Flags: ignoreversion

[Dirs]
Name: "{app}\scripts"

[Icons]
; 开始菜单快捷方式
Name: "{group}\{#MyAppNameCN} - 安装 Photoshop 插件"; Filename: "{app}\scripts\install_to_photoshop.bat"
Name: "{group}\卸载 {#MyAppNameCN}"; Filename: "{uninstallexe}"

[Run]
; 安装完成后不运行 bat，因为 Pascal 代码已处理脚本复制
; 用户可以从开始菜单手动运行

; 卸载时清理 Photoshop 中的插件由下方 CurUninstallStepChanged 负责

[Code]
// Pascal Script 代码用于自定义安装逻辑

var
  PhotoshopPage: TInputOptionWizardPage;
  PhotoshopVersions: array of String;
  PhotoshopPaths: array of String;
  PhotoshopCount: Integer;

// 扫描 Base 目录下所有 "Adobe Photoshop *" 文件夹，已找到的同名版本跳过
procedure AddPhotoshopDirs(Base: String);
var
  FindRec: TFindRec;
  Name, Path: String;
  I: Integer;
  Dup: Boolean;
begin
  if FindFirst(Base + '\Adobe\Adobe Photoshop *', FindRec) then
  begin
    try
      repeat
        if (FindRec.Attributes and FILE_ATTRIBUTE_DIRECTORY) <> 0 then
        begin
          Path := Base + '\Adobe\' + FindRec.Name + '\Presets\Scripts';
          // "Adobe Photoshop 2027" -> "Photoshop 2027"
          Name := Copy(FindRec.Name, 7, Length(FindRec.Name) - 6);
          Dup := False;
          for I := 0 to PhotoshopCount - 1 do
            if PhotoshopVersions[I] = Name then
              Dup := True;
          if (not Dup) and DirExists(Path) then
          begin
            SetArrayLength(PhotoshopVersions, PhotoshopCount + 1);
            SetArrayLength(PhotoshopPaths, PhotoshopCount + 1);
            PhotoshopVersions[PhotoshopCount] := Name;
            PhotoshopPaths[PhotoshopCount] := Path;
            PhotoshopCount := PhotoshopCount + 1;
          end;
        end;
      until not FindNext(FindRec);
    finally
      FindClose(FindRec);
    end;
  end;
end;

// 扫描已安装的 Photoshop 版本（自动识别新版本，无需维护年份列表）
procedure ScanPhotoshopVersions();
begin
  PhotoshopCount := 0;
  SetArrayLength(PhotoshopVersions, 0);
  SetArrayLength(PhotoshopPaths, 0);
  // 64 位 Program Files 优先，32 位作为补充
  AddPhotoshopDirs(ExpandConstant('{pf64}'));
  AddPhotoshopDirs(ExpandConstant('{pf32}'));
end;

// 初始化向导
procedure InitializeWizard();
var
  I: Integer;
begin
  ScanPhotoshopVersions();
  
  // 创建 Photoshop 选择页面
  PhotoshopPage := CreateInputOptionPage(wpSelectDir,
    '选择 Photoshop 版本',
    '选择要安装插件的 Photoshop 版本',
    '检测到以下 Photoshop 版本，请选择要安装插件的版本：',
    True, False);
  
  if PhotoshopCount > 0 then
  begin
    for I := 0 to PhotoshopCount - 1 do
    begin
      PhotoshopPage.Add(PhotoshopVersions[I]);
      PhotoshopPage.Values[I] := True;  // 默认全选
    end;
  end
  else
  begin
    PhotoshopPage.Add('未检测到 Photoshop（稍后手动安装）');
    PhotoshopPage.Values[0] := True;
  end;
end;

// 安装完成后复制 JSX 和 config.json 到选中的 Photoshop 版本
procedure CurStepChanged(CurStep: TSetupStep);
var
  I: Integer;
  SourceFile, DestFile, ConfigFile, ConfigContent, ConfigDest: String;
  AppPath: String;
  EscapedPath: String;
  Failed: String;
begin
  if CurStep = ssPostInstall then
  begin
    AppPath := ExpandConstant('{app}');
    
    // 生成 superstaroff.config.json（专属文件名避免与其他脚本冲突）
    // 反斜杠需转义为 \\ 才是合法 JSON
    ConfigFile := AppPath + '\superstaroff.config.json';
    // Inno Setup 的 Pascal Script 没有 Delphi 的 StringReplace，
    // 只有就地修改的 StringChangeEx
    EscapedPath := AppPath;
    StringChangeEx(EscapedPath, '\', '\\', True);
    ConfigContent := '{' + #13#10 +
                     '    "version": "{#MyAppVersion}",' + #13#10 +
                     '    "installDir": "' + EscapedPath + '"' + #13#10 +
                     '}';
    SaveStringToFile(ConfigFile, ConfigContent, False);

    SourceFile := AppPath + '\scripts\慧眼去星.jsx';
    Failed := '';

    for I := 0 to PhotoshopCount - 1 do
    begin
      if PhotoshopPage.Values[I] then
      begin
        // 复制 JSX 脚本和专属 config 到 Photoshop Scripts 目录
        DestFile := PhotoshopPaths[I] + '\慧眼去星.jsx';
        ConfigDest := PhotoshopPaths[I] + '\superstaroff.config.json';
        if not (FileCopy(SourceFile, DestFile, False) and
                FileCopy(ConfigFile, ConfigDest, False)) then
          Failed := Failed + #13#10 + '  ' + PhotoshopVersions[I];
      end;
    end;

    // 复制失败时明确告知，而不是让用户在 PS 菜单里找不到插件
    if Failed <> '' then
      // SuppressibleMsgBox：静默安装（/SUPPRESSMSGBOXES）时不会弹窗卡住
      SuppressibleMsgBox('以下 Photoshop 版本的插件安装失败：' + Failed + #13#10#13#10 +
             '请关闭 Photoshop 后，从开始菜单运行「' + '{#MyAppNameCN}' +
             ' - 安装 Photoshop 插件」重试。', mbError, MB_OK, IDOK);
  end;
end;

// 删除 Base 目录下所有 Photoshop 版本中的插件文件
procedure RemoveFromPhotoshopDirs(Base: String);
var
  FindRec: TFindRec;
  Dir: String;
begin
  if FindFirst(Base + '\Adobe\Adobe Photoshop *', FindRec) then
  begin
    try
      repeat
        if (FindRec.Attributes and FILE_ATTRIBUTE_DIRECTORY) <> 0 then
        begin
          Dir := Base + '\Adobe\' + FindRec.Name + '\Presets\Scripts';
          if FileExists(Dir + '\慧眼去星.jsx') then
            DeleteFile(Dir + '\慧眼去星.jsx');
          // 同时清理 superstaroff.config.json
          if FileExists(Dir + '\superstaroff.config.json') then
            DeleteFile(Dir + '\superstaroff.config.json');
        end;
      until not FindNext(FindRec);
    finally
      FindClose(FindRec);
    end;
  end;
end;

// 卸载时删除 Photoshop 中的脚本
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
  begin
    RemoveFromPhotoshopDirs(ExpandConstant('{pf64}'));
    RemoveFromPhotoshopDirs(ExpandConstant('{pf32}'));
  end;
end;
