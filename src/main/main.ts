/**
 * Electron の起動順を組み立て、単一インスタンスとメインウィンドウを維持する
 * ポータブル判定と userData はウィンドウ生成より前に決め、終了時の保存は store へ委譲する
 * @file
 */
import PATH from 'node:path';
import { app, BrowserWindow } from 'electron';
import { AttachWindowSecurityHandlers, GetPreloadPath, GetRendererIndexPath, RegisterIpcHandlers, SetMainWindow } from './ipc';
import { LOGGER } from './logger';
import { PORTABLE_APP_USER_MODEL_ID } from './portable-mode';
import { ApplyPortableRuntimeIfNeeded, GetPortableExeDir, IsPortableRuntime } from './portable-runtime';
import { GetCachedData, LoadLauncherData } from './store';
import { InitUpdater, SetAutoUpdaterWindow } from './updater';
import { GetAppIconPath } from './icon';
import { ApplyTitleBarOverlay, ClampWindowSize, DEFAULT_WINDOW_HEIGHT, DEFAULT_WINDOW_WIDTH, GetMinWindowWidthForPaneCount, GetWindowSizeLimits, MIN_WINDOW_HEIGHT, ResolveWindowChromeColors, ResolveTitleBarOverlay } from './window';
import { RUNNING_APPS_MONITOR } from './running-apps';

/** パッケージ版 AppUserModelID */
const PACKAGED_APP_USER_MODEL_ID = 'jp.tm-systems.tms-app-launcher';

/** 開発版 AppUserModelID */
const DEV_APP_USER_MODEL_ID = 'jp.tm-systems.tms-app-launcher.dev';

/** メインウィンドウ参照 */
let mainWindow: BrowserWindow | null = null;

/**
 * 開発時の userData 分離
 */
function ConfigureDevUserData(): void {
	// -------------------------------------------------------------
	// ポータブルは exe 隣の data を維持する。開発用パスへ移さない
	// -------------------------------------------------------------
	if (IsPortableRuntime()) {
		return;
	}

	// -------------------------------------------------------------
	// 未パッケージだけ userData を開発用ディレクトリにする。パッケージ版は既定のまま
	// -------------------------------------------------------------
	if (!app.isPackaged) {
		app.setPath('userData', PATH.join(app.getPath('appData'), 'tms-app-launcher-dev'));
	}
}

/**
 * 未捕捉例外をログに記録する
 */
function RegisterGlobalErrorHandlers(): void {
	process.on('uncaughtException', (error) => {
		LOGGER.Error('Uncaught exception in main process', {
			// 例外メッセージ。空のときもある
			error: error.message,
			// スタック。未設定のときは undefined を JSON に含む
			stack: error.stack
		});
	});

	process.on('unhandledRejection', (reason) => {
		LOGGER.Error('Unhandled rejection in main process', {
			// Error でなければ文字列化。理由が空のときもある
			reason: reason instanceof Error ? reason.message : String(reason)
		});
	});
}

/**
 * AppUserModelID を取得する
 * @returns {string} AppUserModelID
 */
function ResolveAppUserModelId(): string {
	// ポータブルは専用 ID。パッケージ版 ID とタスクバーを分けない
	if (IsPortableRuntime()) {
		return PORTABLE_APP_USER_MODEL_ID;
	}

	return app.isPackaged ? PACKAGED_APP_USER_MODEL_ID : DEV_APP_USER_MODEL_ID;
}

/**
 * 現在の外観設定を取得する
 * @param {'system' | 'dark' | 'light'} fallback フォールバック値
 * @returns {'system' | 'dark' | 'light'} 外観設定
 */
function ResolveCurrentAppearance(fallback: 'system' | 'dark' | 'light'): 'system' | 'dark' | 'light' {
	return GetCachedData()?.settings.appearance ?? fallback;
}

/**
 * preload へ渡す初期ウィンドウクローム色引数を作る
 * @param {'system' | 'dark' | 'light'} appearance 外観設定
 * @returns {string[]} preload 追加引数
 */
function CreatePreloadWindowChromeArgs(appearance: 'system' | 'dark' | 'light'): string[] {
	// 外観から決めた #RRGGBB。取得失敗時はフォールバック色
	const COLORS = ResolveWindowChromeColors(appearance);

	return [`--tms-al-window-chrome-colors=${encodeURIComponent(JSON.stringify(COLORS))}`, '--tms-al-window-focused=true'];
}

/**
 * メインウィンドウを生成する
 * @returns {BrowserWindow} ウィンドウ
 */
function CreateMainWindow(): BrowserWindow {
	// -----------------------------------------------
	// 読込結果。data が null なら未保存で、幅と外観は既定に落ちる
	// -----------------------------------------------
	const LOAD_RESULT       = LoadLauncherData();
	// data 内の settings。data が無いときは undefined で各項目は既定
	const SETTINGS          = LOAD_RESULT.data?.settings;
	// ペイン数。未設定は 1。単位は個
	const PANE_COUNT        = SETTINGS?.paneCount ?? 1;
	// 作業領域に収まる最小最大。単位は px。ウィンドウ未生成なのでプライマリ
	const LIMITS            = GetWindowSizeLimits(undefined, PANE_COUNT);
	// ペイン数から決めた最小幅。単位は px
	const MIN_WIDTH         = GetMinWindowWidthForPaneCount(PANE_COUNT);
	// 保存幅高を制限内へ丸めた値。未設定の幅高は 480 と 720。単位は px
	const SIZE              = ClampWindowSize(SETTINGS?.window.width ?? DEFAULT_WINDOW_WIDTH, SETTINGS?.window.height ?? DEFAULT_WINDOW_HEIGHT, LIMITS);
	// ico の絶対パス。見つからないときは undefined で OS 既定アイコン
	const ICON_PATH         = GetAppIconPath();
	// 外観。未設定は system
	const APPEARANCE        = SETTINGS?.appearance ?? 'system';
	// win32 のときだけ titleBarOverlay を渡す
	const IS_WIN            = process.platform === 'win32';
	// Windows の色と高さ。非 Windows は undefined で BrowserWindow 既定
	const TITLE_BAR_OVERLAY = IS_WIN ? ResolveTitleBarOverlay(APPEARANCE) : undefined;

	// ico が見つかったときだけ記録する。undefined のときは既定アイコン
	if (ICON_PATH) {
		LOGGER.Info('Window icon configured', {
			// 採用した ico の絶対パス。候補の先頭で存在したもの
			iconPath: ICON_PATH
		});
	}

	// -----------------------------------------------
	// ready-to-show まで表示しないウィンドウを作る
	// -----------------------------------------------
	const WIN = new BrowserWindow({
		// 保存値を制限内へ丸めた幅。単位は px
		width: SIZE.width,
		// 同じ高さ。単位は px
		height: SIZE.height,
		// ペイン数由来の最小幅。単位は px
		minWidth: MIN_WIDTH,
		// 最小高さ。単位は px。固定 480
		minHeight: MIN_WINDOW_HEIGHT,
		// 画面中央。座標は保存しない
		center: true,
		// メニューバーを隠す
		autoHideMenuBar: true,
		// ready-to-show まで出さない
		show: false,
		// タスクバーに出るタイトル
		title: 'TMS-AppsLauncher',
		// オーバーレイ色。非 Windows や色未設定では undefined で既定
		backgroundColor: TITLE_BAR_OVERLAY?.color,
		// ico があるときだけ icon を渡す。無いときは空オブジェクト
		...(ICON_PATH
			? {
				// 見つかった ico。候補が無いときはこのオブジェクト自体を渡さない
				icon: ICON_PATH
			}
			: {}),
		// win32 のときだけオーバーレイ色を渡す。それ以外はタイトルを隠すだけ
		...(IS_WIN
			? {
				// ネイティブのタイトル文字列を隠し、オーバーレイで描く
				titleBarStyle: 'hidden',
				// 背景、文字色、高さ。非 Windows では渡さない
				titleBarOverlay: TITLE_BAR_OVERLAY
			}
			: {
				// 非 Windows もタイトルバーは隠す。オーバーレイ用の色は渡さない
				titleBarStyle: 'hidden'
			}),
		// sandbox 付き preload。レンダラーから Node は触らせない
		webPreferences: {
			// preload スクリプトのパス。サンドボックス内で実行される
			preload: GetPreloadPath(),
			// ページの JS から Electron の内部を隔離する
			contextIsolation: true,
			// レンダラーで require できないようにする
			nodeIntegration: false,
			// レンダラーを OS サンドボックスで動かす
			sandbox: true,
			// 初回 paint 前の色とフォーカス。空にはしない
			additionalArguments: CreatePreloadWindowChromeArgs(APPEARANCE)
		}
	});

	// 同じ ico をウィンドウアイコンにも設定する。無いときは既定のまま
	if (ICON_PATH) {
		WIN.setIcon(ICON_PATH);
	}

	AttachWindowSecurityHandlers(WIN);

	WIN.once('ready-to-show', () => {
		WIN.show();
		void RUNNING_APPS_MONITOR.Refresh();
	});

	WIN.loadFile(GetRendererIndexPath());

	WIN.on('close', (event) => {
		// 破棄済みなら閉じるのを止めない
		if (WIN.isDestroyed()) {
			return;
		}

		event.preventDefault();
		WIN.webContents.send('app:before-close');
	});

	WIN.on('closed', () => {
		mainWindow = null;
		SetMainWindow(null);
		SetAutoUpdaterWindow(null);
		RUNNING_APPS_MONITOR.SetWindow(null);
	});

	WIN.on('focus', () => {
		ApplyTitleBarOverlay(WIN, ResolveCurrentAppearance(APPEARANCE), true);
		WIN.webContents.send('window:focus-changed', true);
		void RUNNING_APPS_MONITOR.Refresh();
	});

	WIN.on('blur', () => {
		ApplyTitleBarOverlay(WIN, ResolveCurrentAppearance(APPEARANCE), false);
		WIN.webContents.send('window:focus-changed', false);
	});

	WIN.on('restore', () => {
		void RUNNING_APPS_MONITOR.Refresh();
	});

	// -----------------------------------------------
	// 参照を公開し、起動中アプリの監視を始める
	// -----------------------------------------------
	mainWindow = WIN;
	SetMainWindow(WIN);
	RUNNING_APPS_MONITOR.SetWindow(WIN);
	void RUNNING_APPS_MONITOR.UpdateRegisteredApps(LOAD_RESULT.data?.apps ?? []);
	RUNNING_APPS_MONITOR.Start();

	return WIN;
}

/**
 * 単一インスタンスロックを設定する
 * @returns {boolean} ロック取得成功なら true
 */
function RequestSingleInstance(): boolean {
	// 取れなければ false。他プロセスが既に起動している
	const GOT_LOCK = app.requestSingleInstanceLock();

	// ロック失敗。このプロセスは終了し、先に起動した側が前面化する
	if (!GOT_LOCK) {
		app.quit();
		return false;
	}

	// ---------------------------------------------------
	// 第二インスタンスは新しいプロセスを残さず、既存ウィンドウを前面化する
	// ---------------------------------------------------
	app.on('second-instance', () => {
		// ウィンドウが無い、または破棄済み。作り直して終わる
		if (!mainWindow) {
			mainWindow = CreateMainWindow();
			return;
		}

		// 最小化中だけ戻す。通常表示ではフォーカスのみ
		if (mainWindow.isMinimized()) {
			mainWindow.restore();
		}

		mainWindow.focus();
	});

	return true;
}

/**
 * アプリケーションを起動する
 */
function Bootstrap(): void {
	// ----------------------------------------------
	// userData を決め、ログを始める
	// ----------------------------------------------
	ApplyPortableRuntimeIfNeeded();
	ConfigureDevUserData();
	app.setAppUserModelId(ResolveAppUserModelId());
	RegisterGlobalErrorHandlers();
	LOGGER.Init();

	// ポータブル適用済みのときだけ保存先を記録する。通常起動は出さない
	if (IsPortableRuntime()) {
		LOGGER.Info('Portable mode enabled', {
			// ポータブル exe のディレクトリ。適用済みなので null にはならない
			exeDir: GetPortableExeDir(),
			// 切替後の userData。exe 隣の data
			userData: app.getPath('userData'),
			// 平坦配置なので userData と同じパス
			dataDir: app.getPath('userData')
		});
	}
	RegisterIpcHandlers();

	// ----------------------------------------------
	// ロックを取れなければここで終わる。ウィンドウは作らない
	// ----------------------------------------------
	if (!RequestSingleInstance()) {
		return;
	}

	// ----------------------------------------------
	// 準備完了後にウィンドウと更新確認を始める
	// ----------------------------------------------
	app.whenReady().then(() => {
		// 表示するメインウィンドウ。更新確認がこの参照を使う
		const WIN = CreateMainWindow();
		InitUpdater(WIN);

		app.on('activate', () => {
			// ウィンドウが 0 のときだけ作り直す。残っていれば何もしない
			if (BrowserWindow.getAllWindows().length === 0) {
				CreateMainWindow();
			}
		});
	});

	// ----------------------------------------------
	// 最後のウィンドウが閉じたら監視を止めて終了する
	// ----------------------------------------------
	app.on('window-all-closed', () => {
		RUNNING_APPS_MONITOR.Stop();
		app.quit();
	});
}

try {
	// 未パッケージのときだけホットリロード。パッケージ版は require しない
	if (!app.isPackaged) {
		require('electron-reloader')(module);
	}
} catch {
	// 開発環境でない場合は無視
}

Bootstrap();
