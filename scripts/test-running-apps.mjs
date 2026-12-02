/**
 * 起動中アプリの一致判定と Outlook クラシックの起動前判断を検証する
 * ファイルは書かない。終了コード 0 は成功、アサーション失敗は 1
 * @file
 */
import ASSERT from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import PATH from 'node:path';
import { fileURLToPath } from 'node:url';

/** dist を require する関数。ESM からは createRequire で取る */
const REQUIRE                                                                                                                                                                                                                                                                                                                             = createRequire(import.meta.url);
/** リポジトリルート。dist の一致判定をここから読む */
const ROOT_DIR                                                                                                                                                                                                                                                                                                                            = PATH.resolve(PATH.dirname(fileURLToPath(import.meta.url)), '..');
/** 起動中プロセスと登録アプリの一致。ファイルは書かない */
const { AreSameAppIds: ARE_SAME_APP_IDS, GetProfileDirectory: GET_PROFILE_DIRECTORY, IsExcludedScriptHost: IS_EXCLUDED_SCRIPT_HOST, IsWindowsAppAliasPath: IS_WINDOWS_APP_ALIAS_PATH, GetBatchLaunchExecutable: GET_BATCH_LAUNCH_EXECUTABLE, MatchRunningAppIds: MATCH_RUNNING_APP_IDS, NormalizePathForMatch: NORMALIZE_PATH_FOR_MATCH } = REQUIRE(PATH.join(ROOT_DIR, 'dist', 'main', 'running-apps-match.js'));
/** Outlook クラシックを起動するか、前面化するか、再起動確認か */
const { GetOutlookClassicLaunchAction: GET_OUTLOOK_CLASSIC_LAUNCH_ACTION, IsOutlookClassicExecutable: IS_OUTLOOK_CLASSIC_EXECUTABLE }                                                                                                                                                                                                     = REQUIRE(PATH.join(ROOT_DIR, 'dist', 'main', 'outlook-classic.js'));

ASSERT.equal(NORMALIZE_PATH_FOR_MATCH(' "C:/Tools/App.exe" '), 'c:\\tools\\app.exe');
ASSERT.equal(IS_WINDOWS_APP_ALIAS_PATH('C:\\Users\\tester\\AppData\\Local\\Microsoft\\WindowsApps\\ms-teams.exe', 'C:\\Users\\tester\\AppData\\Local'), true);
ASSERT.equal(IS_WINDOWS_APP_ALIAS_PATH('C:\\Tools\\ms-teams.exe', 'C:\\Users\\tester'), false);
ASSERT.equal(IS_EXCLUDED_SCRIPT_HOST('C:\\Windows\\System32\\cmd.exe'), true);
ASSERT.equal(IS_OUTLOOK_CLASSIC_EXECUTABLE('C:\\Program Files\\Microsoft Office\\root\\Office16\\OUTLOOK.EXE'), true);
ASSERT.equal(IS_OUTLOOK_CLASSIC_EXECUTABLE('C:\\Program Files\\WindowsApps\\Microsoft.OutlookForWindows\\olk.exe'), false);
ASSERT.equal(GET_OUTLOOK_CLASSIC_LAUNCH_ACTION({ processIds: [], windows: [] }), 'launch');
ASSERT.equal(GET_OUTLOOK_CLASSIC_LAUNCH_ACTION({ processIds: [100], windows: [] }), 'confirm-restart');
ASSERT.equal(
	GET_OUTLOOK_CLASSIC_LAUNCH_ACTION({
		processIds: [100],
		windows: [{ pid: 100, hWnd: '123456', windowTitle: '受信トレイ - Outlook' }]
	}),
	'activate'
);
ASSERT.equal(GET_BATCH_LAUNCH_EXECUTABLE(['@echo off', 'set "FirefoxDebugFdeExe=C:\\Program Files\\Firefox Developer Edition\\firefox.exe"', 'start "" "%FirefoxDebugFdeExe%" -no-remote'].join('\n')), 'C:\\Program Files\\Firefox Developer Edition\\firefox.exe');

/** 比較する登録アプリ。実行パスが空の件はウィンドウタイトルや AUMID で見る */
const REGISTERED_APPS = [
	{ id: 'exact', executablePath: 'C:\\Tools\\Editor.exe', allowAliasFileNameFallback: false },
	{ id: 'alias', executablePath: 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WindowsApps\\ms-teams.exe', allowAliasFileNameFallback: true },
	{ id: 'same-name-no-fallback', executablePath: 'C:\\Other\\ms-teams.exe', allowAliasFileNameFallback: false },
	{ id: 'script-host', executablePath: 'C:\\Windows\\System32\\cmd.exe', allowAliasFileNameFallback: false },
	{ id: 'firefox-developer', executablePath: 'C:\\Program Files\\Firefox Developer Edition\\firefox.exe', allowAliasFileNameFallback: false },
	{ id: 'edge-profile-1', executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', allowAliasFileNameFallback: false, profileDirectory: 'profile 1', profileNames: ['TMSystems'], appUserModelId: 'MSEdge.UserData.Profile1' },
	{ id: 'edge-profile-2', executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', allowAliasFileNameFallback: false, profileDirectory: 'profile 2', profileNames: ['個人用'], appUserModelId: 'MSEdge.UserData.Profile2' },
	{ id: 'edge-profile-4', executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', allowAliasFileNameFallback: false, profileDirectory: 'profile 4', profileNames: ['プロファイル 1', '職場'], appUserModelId: 'MSEdge.UserData.Profile4' },
	{ id: 'outlook-classic', executablePath: 'C:\\Program Files\\Microsoft Office\\root\\Office16\\OUTLOOK.EXE', allowAliasFileNameFallback: false, appUserModelId: 'Microsoft.Office.OUTLOOK.EXE.15', windowTitle: 'Outlook (classic)' },
	{ id: 'outlook-new', executablePath: '', allowAliasFileNameFallback: false, appUserModelId: 'Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows', windowTitle: 'Outlook' },
	{ id: 'teams-link', executablePath: '', allowAliasFileNameFallback: false, appUserModelId: 'MSTeams_8wekyb3d8bbwe!MSTeams', windowTitle: 'Microsoft Teams' },
	{ id: 'teams-alias', executablePath: 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WindowsApps\\MSTeams_8wekyb3d8bbwe\\ms-teams.exe', allowAliasFileNameFallback: true },
	{ id: 'pidl', executablePath: 'D:\\Program Files\\WinMerge\\WinMergeU.exe', allowAliasFileNameFallback: false, appUserModelId: 'Thingamahoochie.WinMerge', windowTitle: 'WinMerge' },
	{ id: 'console-title', executablePath: 'C:\\Windows\\System32\\cmd.exe', allowAliasFileNameFallback: false, windowTitle: 'Streaming Driver' },
	{ id: 'obsidian-launcher', executablePath: 'C:\\Windows\\System32\\cmd.exe', allowAliasFileNameFallback: false, windowTitle: 'Obsidian Backup Launcher' },
	{ id: 'docker', executablePath: 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe', allowAliasFileNameFallback: false, windowTitle: 'Docker Desktop' }
];
/** いま動いているプロセス。パスの大文字小文字やエイリアス先の違いを含む */
const PROCESSES       = [
	{ pid: 1, processName: 'Editor', executablePath: 'c:\\tools\\EDITOR.exe', commandLine: '', windowTitle: '', appUserModelId: '' },
	{ pid: 2, processName: 'ms-teams', executablePath: 'C:\\Program Files\\WindowsApps\\MSTeams_1\\ms-teams.exe', commandLine: '', windowTitle: '', appUserModelId: '' },
	{ pid: 3, processName: 'cmd', executablePath: 'C:\\Windows\\System32\\cmd.exe', commandLine: '', windowTitle: '', appUserModelId: '' },
	{ pid: 4, processName: 'Editor', executablePath: 'C:\\Tools\\Editor.exe', commandLine: '', windowTitle: '', appUserModelId: '' },
	{ pid: 5, processName: 'msedge', executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', commandLine: 'msedge.exe', windowTitle: 'Microsoft Edge の新機能 および他 50 ページ - 個人用 - Microsoft Edge', appUserModelId: '' },
	{ pid: 6, processName: 'WinMergeU', executablePath: 'D:\\Program Files\\WinMerge\\WinMergeU.exe', commandLine: '', windowTitle: 'compare.txt - WinMerge 2.16', appUserModelId: '' },
	{ pid: 7, processName: 'WindowsTerminal', executablePath: 'C:\\Program Files\\WindowsApps\\WindowsTerminal.exe', commandLine: '', windowTitle: 'Streaming Driver', appUserModelId: '' },
	{ pid: 8, processName: 'Obsidian', executablePath: 'D:\\Program Files\\Obsidian\\Obsidian.exe', commandLine: '', windowTitle: 'Vault - Obsidian', appUserModelId: '' },
	{ pid: 9, processName: 'Docker Desktop', executablePath: 'C:\\Program Files\\Docker\\Docker\\frontend\\Docker Desktop.exe', commandLine: '', windowTitle: 'Docker Desktop', appUserModelId: '' },
	{ pid: 11, processName: 'firefox', executablePath: 'C:\\Program Files\\Firefox Developer Edition\\firefox.exe', commandLine: 'firefox.exe -no-remote', windowTitle: 'about:debugging - Firefox Developer Edition', appUserModelId: '' }
];

// 値だけをクォートした形。ブラウザが作るショートカットの引数
ASSERT.equal(GET_PROFILE_DIRECTORY('--profile-directory="Profile 4"'), 'profile 4');
// 引数全体をクォートした形。Node の spawn が空白を含む引数を渡すときにこうなる
ASSERT.equal(GET_PROFILE_DIRECTORY('"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" "--profile-directory=Profile 1"'), 'profile 1');
// クォートしない形。空白の無いフォルダ名
ASSERT.equal(GET_PROFILE_DIRECTORY('msedge.exe --profile-directory=Default'), 'default');
ASSERT.deepEqual(MATCH_RUNNING_APP_IDS(REGISTERED_APPS, PROCESSES), ['alias', 'console-title', 'docker', 'edge-profile-2', 'exact', 'firefox-developer', 'pidl', 'teams-alias']);
ASSERT.deepEqual(
	MATCH_RUNNING_APP_IDS(REGISTERED_APPS, [
		{
			pid: 10,
			processName: 'msedge',
			executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
			commandLine: 'msedge.exe',
			windowTitle: 'Edge',
			appUserModelId: 'MSEdge.UserData.Profile1'
		}
	]),
	['edge-profile-1']
);
ASSERT.deepEqual(
	MATCH_RUNNING_APP_IDS(REGISTERED_APPS, [
		{
			pid: 12,
			processName: 'msedge',
			executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
			commandLine: 'msedge.exe',
			windowTitle: 'TMSystems - ソフトウェア工房 および他 16 ページ - 職場 - Microsoft Edge',
			appUserModelId: ''
		}
	]),
	['edge-profile-4']
);
ASSERT.deepEqual(
	MATCH_RUNNING_APP_IDS(REGISTERED_APPS, [
		{
			pid: 13,
			processName: 'OUTLOOK',
			executablePath: 'C:\\Program Files\\Microsoft Office\\root\\Office16\\OUTLOOK.EXE',
			commandLine: '',
			windowTitle: '受信トレイ - taku.miyamoto.01@tm-systems.jp - Outlook',
			appUserModelId: ''
		}
	]),
	['outlook-classic']
);
ASSERT.deepEqual(
	MATCH_RUNNING_APP_IDS(REGISTERED_APPS, [
		{
			pid: 14,
			processName: 'olk',
			executablePath: 'C:\\Program Files\\WindowsApps\\Microsoft.OutlookForWindows_1.2026.707.300_x64__8wekyb3d8bbwe\\olk.exe',
			commandLine: '',
			windowTitle: 'メール - TMSystems 代表 - Outlook',
			appUserModelId: 'Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows'
		}
	]),
	['outlook-new']
);
/** Teams の登録だけ。リンクとエイリアスの両方に当たることを見る */
const TEAMS_REGISTERED_APPS = REGISTERED_APPS.filter((app) => app.id.startsWith('teams-'));

ASSERT.deepEqual(
	MATCH_RUNNING_APP_IDS(TEAMS_REGISTERED_APPS, [
		{
			pid: 15,
			processName: 'ms-teams',
			executablePath: 'C:\\Program Files\\WindowsApps\\MSTeams_26163.405.4842.717_x64__8wekyb3d8bbwe\\ms-teams.exe',
			commandLine: '',
			windowTitle: 'Microsoft Teams',
			appUserModelId: 'MSTeams_8wekyb3d8bbwe!MSTeams'
		}
	]),
	['teams-alias', 'teams-link']
);

/** Chrome のプロファイル別の登録。Chrome はタイトルにプロファイル名を出さないため、ウィンドウの AppUserModelID だけで判定できる */
const CHROME_PROFILE_APPS    = [
	{
		// 登録アプリの ID
		id                        : 'chrome-profile-1',
		// Chrome の安定版
		executablePath            : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
		// エイリアスのファイル名だけでの一致は使わない
		allowAliasFileNameFallback: false,
		// ショートカットの --profile-directory
		profileDirectory          : 'profile 1',
		// Local State の表示名。Chrome のウィンドウのタイトルには出ない
		profileNames              : ['代表'],
		// ショートカットの AppUserModelID。2026-11-23 に実測したウィンドウの ID と同じ形
		appUserModelId            : 'Chrome.UserData.Profile1'
	},
	{
		// 登録アプリの ID
		id                        : 'chrome-profile-2',
		// Chrome の安定版
		executablePath            : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
		// エイリアスのファイル名だけでの一致は使わない
		allowAliasFileNameFallback: false,
		// ショートカットの --profile-directory
		profileDirectory          : 'profile 2',
		// Local State の表示名
		profileNames              : ['DT'],
		// ショートカットの AppUserModelID
		appUserModelId            : 'Chrome.UserData.Profile2'
	}
];
/** Chrome の Profile 1 のウィンドウ。プロファイル指定なしで起動したプロセスに属し、コマンドラインからはプロファイルが分からない */
const CHROME_PROFILE1_WINDOW = {
	// プロセス ID
	pid           : 16,
	// プロセス名
	processName   : 'chrome',
	// Chrome の安定版
	executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
	// プロファイル指定の無いコマンドライン
	commandLine   : 'chrome.exe',
	// プロファイル名を含まないタイトル
	windowTitle   : '新しいタブ - Google Chrome',
	// ウィンドウの AppUserModelID。PropVariant を 24 バイトにして読めるようになった値
	appUserModelId: 'Chrome.UserData.Profile1'
};

// ウィンドウの ID が読めれば、そのプロファイルの登録だけが起動中になる
ASSERT.deepEqual(MATCH_RUNNING_APP_IDS(CHROME_PROFILE_APPS, [CHROME_PROFILE1_WINDOW]), ['chrome-profile-1']);
// ID が空（PropVariant が 16 バイトだった頃の値）だと、タイトルにもコマンドラインにも手がかりが無く、どちらも起動中にならない
ASSERT.deepEqual(MATCH_RUNNING_APP_IDS(CHROME_PROFILE_APPS, [{ ...CHROME_PROFILE1_WINDOW, appUserModelId: '' }]), []);

/** Profile 1 のショートカットで起動した Edge のプロセスに、Profile 4 のウィンドウだけが残った状態。Profile 1 のウィンドウは閉じてある */
const EDGE_PROFILE4_WINDOW_IN_PROFILE1_PROCESS = {
	// プロセス ID
	pid           : 17,
	// プロセス名
	processName   : 'msedge',
	// Edge の安定版
	executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
	// 最初に起動したときのコマンドライン。後から別のプロファイルのウィンドウを開いても変わらない
	commandLine   : '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --profile-directory="Profile 1"',
	// Profile 4 のウィンドウのタイトル。U+200B は実際の Edge のタイトルにある幅ゼロ空白
	windowTitle   : '設定 - 職場 - Microsoft\u200b Edge',
	// Profile 4 のウィンドウの AppUserModelID
	appUserModelId: 'MSEdge.UserData.Profile4'
};

// コマンドラインが Profile 1 でも、ウィンドウが Profile 4 なら Profile 4 の登録だけが起動中になる
ASSERT.deepEqual(MATCH_RUNNING_APP_IDS(REGISTERED_APPS, [EDGE_PROFILE4_WINDOW_IN_PROFILE1_PROCESS]), ['edge-profile-4']);
// AppUserModelID が空でも、タイトルのプロファイル名で Profile 4 の登録だけが起動中になる
ASSERT.deepEqual(MATCH_RUNNING_APP_IDS(REGISTERED_APPS, [{ ...EDGE_PROFILE4_WINDOW_IN_PROFILE1_PROCESS, appUserModelId: '' }]), ['edge-profile-4']);
// AppUserModelID もタイトルのプロファイル名も無いと、コマンドラインに Profile 1 があっても起動中にならない
ASSERT.deepEqual(MATCH_RUNNING_APP_IDS(REGISTERED_APPS, [{ ...EDGE_PROFILE4_WINDOW_IN_PROFILE1_PROCESS, windowTitle: 'Microsoft\u200b Edge', appUserModelId: '' }]), []);

/** ウィンドウ列挙スクリプトのバイト列。ファイルは書かない */
const TASKBAR_SCRIPT_BYTES = readFileSync(PATH.join(ROOT_DIR, 'resources', 'get-taskbar-apps.ps1'));

// Windows PowerShell 5.1 が UTF-8 として読むよう、BOM で始まる
ASSERT.deepEqual([...TASKBAR_SCRIPT_BYTES.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
// PropVariant を x64 の PROPVARIANT と同じ 24 バイトで確保している。16 バイトだとウィンドウの AppUserModelID を読めない
ASSERT.match(TASKBAR_SCRIPT_BYTES.toString('utf8'), /\[StructLayout\(LayoutKind\.Explicit, Size = 24\)\]\s+private struct PropVariant/);
ASSERT.equal(ARE_SAME_APP_IDS(['b', 'a'], ['a', 'b']), true);
ASSERT.equal(ARE_SAME_APP_IDS(['a'], ['a', 'b']), false);

console.log('Running app matching tests passed');
