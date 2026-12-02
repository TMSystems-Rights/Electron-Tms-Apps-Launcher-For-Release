/**
 * レンダラーからの IPC を受け、起動、設定、アイコン取得を main 側の関数へ渡す
 * ウィンドウ参照は setMainWindow で受け取り、このファイルはウィンドウを生成しない
 * @file
 */
import PATH from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, systemPreferences } from 'electron';
import { IsAdministrator } from './admin';
import { LaunchApp } from './launcher';
import { LOGGER } from './logger';
import { GetIconDataUrl, IsValidExecutablePath, PathExists, ResolveAppName } from './native';
import { GetCachedData, GetConfigInfo, GetDefaultSettings, LoadLauncherData, MigrateDataDir, PersistCurrentWindowSize, SaveLauncherData } from './store';
import { IsPortableRuntime } from './portable-runtime';
import type { AppContextMenuAction, LauncherData, LaunchAppPayload } from './types';
import type { LogLevel } from './logger';
import { ApplyTitleBarOverlay, ClampWindowSize, GetMinWindowWidthForPaneCount, GetWindowSizeLimits, MIN_WINDOW_HEIGHT, ResolveWindowChromeColors } from './window';
import type { PaneCount } from './types';
import { CheckForUpdatesManual } from './updater';
import { RUNNING_APPS_MONITOR } from './running-apps';

/** メインウィンドウ参照 */
let mainWindow: BrowserWindow | null = null;

/**
 * メインウィンドウ参照を設定する
 * @param {BrowserWindow | null} win ウィンドウ
 */
export function SetMainWindow(win: BrowserWindow | null): void {
	mainWindow = win;
}

/**
 * テーマ設定を nativeTheme に反映する
 * @param {'system' | 'dark' | 'light'} appearance 外観設定
 */
function ApplyAppearance(appearance: 'system' | 'dark' | 'light'): void {
	// OS のアプリモードに追従する
	if (appearance === 'system') {
		nativeTheme.themeSource = 'system';
		return;
	}

	nativeTheme.themeSource = appearance;
}

/**
 * 現在の外観設定を取得する
 * @returns {'system' | 'dark' | 'light'} 外観設定
 */
function GetCurrentAppearance(): 'system' | 'dark' | 'light' {
	return GetCachedData()?.settings.appearance ?? 'system';
}

/**
 * ウィンドウクローム色変更を UI へ通知する
 */
function SyncWindowChromeColors(): void {
	// 保存済みの外観。未保存のときは system
	const APPEARANCE = GetCurrentAppearance();

	// メインウィンドウが生成済みである
	if (mainWindow) {
		ApplyTitleBarOverlay(mainWindow, APPEARANCE);
	}

	mainWindow?.webContents.send('theme:updated');
}

/**
 * IPC ハンドラを登録する
 */
export function RegisterIpcHandlers(): void {
	// ----------------------------------------------
	// バージョンと更新確認
	// ----------------------------------------------
	ipcMain.handle('app:getVersion', () => {
		return { version: app.getVersion() };
	});

	ipcMain.handle('app:isAdministrator', () => {
		return IsAdministrator();
	});

	ipcMain.handle('update:check', () => {
		return CheckForUpdatesManual();
	});

	// ----------------------------------------------
	// ランチャーデータの読み書き
	// ----------------------------------------------
	ipcMain.handle('data:load', () => {
		return LoadLauncherData();
	});

	ipcMain.handle('data:save', (_event, data: LauncherData) => {
		// 保存の成否。失敗時は success が false
		const RESULT = SaveLauncherData(data);

		// 保存に成功し、かつアプリ一覧が配列である。どちらか欠けると監視対象は更新しない
		if (RESULT.success && Array.isArray(data?.apps)) {
			void RUNNING_APPS_MONITOR.UpdateRegisteredApps(data.apps);
		}

		return RESULT;
	});

	ipcMain.handle('data:getCached', () => {
		return GetCachedData();
	});

	// ----------------------------------------------
	// パスとアイコンの問い合わせ
	// ----------------------------------------------
	ipcMain.handle('native:getIcon', async (_event, filePath: string) => {
		// パスが空、または文字列でない
		if (!filePath || typeof filePath !== 'string') {
			return null;
		}

		return GetIconDataUrl(filePath);
	});

	ipcMain.handle('native:resolveAppName', async (_event, filePath: string) => {
		// パスが空、または文字列でない
		if (!filePath || typeof filePath !== 'string') {
			return '';
		}

		return ResolveAppName(filePath);
	});

	ipcMain.handle('native:pathExists', (_event, filePath: string) => {
		return PathExists(filePath);
	});

	ipcMain.handle('native:isValidExecutablePath', (_event, filePath: string) => {
		return IsValidExecutablePath(filePath);
	});

	// ----------------------------------------------
	// ファイル選択ダイアログ
	// ----------------------------------------------
	ipcMain.handle('dialog:openExecutable', async () => {
		// 親ウィンドウが無く、ダイアログを出せない
		if (!mainWindow) {
			return null;
		}

		// ユーザーが選んだパス。キャンセル時は canceled が true
		const RESULT = await dialog.showOpenDialog(mainWindow, {
			// ダイアログタイトル
			title: '実行ファイルを選択',
			// ファイルのみ選べる。フォルダは選べない
			properties: ['openFile'],
			// 初期表示する拡張子。最後は全ファイル
			filters: [
				{ name: '実行ファイル/ショートカット', extensions: ['exe', 'lnk'] },
				{ name: 'すべてのファイル', extensions: ['*'] }
			]
		});

		// キャンセルされた、または選択パスが 0 件である
		if (RESULT.canceled || RESULT.filePaths.length === 0) {
			return null;
		}

		return RESULT.filePaths[0];
	});

	ipcMain.handle('dialog:openImage', async () => {
		// 親ウィンドウが無く、ダイアログを出せない
		if (!mainWindow) {
			return null;
		}

		// ユーザーが選んだ画像パス。キャンセル時は canceled が true
		const RESULT = await dialog.showOpenDialog(mainWindow, {
			// ダイアログタイトル
			title: 'アイコン画像を選択',
			// ファイルのみ選べる
			properties: ['openFile'],
			// 初期表示する画像拡張子。最後は全ファイル
			filters: [
				{ name: '画像ファイル', extensions: ['png', 'webp', 'ico', 'jpg', 'jpeg'] },
				{ name: 'すべてのファイル', extensions: ['*'] }
			]
		});

		// キャンセルされた、または選択パスが 0 件である
		if (RESULT.canceled || RESULT.filePaths.length === 0) {
			return null;
		}

		return RESULT.filePaths[0];
	});

	ipcMain.handle('dialog:openDirectory', async () => {
		// 親ウィンドウが無く、ダイアログを出せない
		if (!mainWindow) {
			return null;
		}

		// ユーザーが選んだフォルダ。キャンセル時は canceled が true
		const RESULT = await dialog.showOpenDialog(mainWindow, {
			// ダイアログタイトル
			title: 'フォルダを選択',
			// フォルダ選択。無ければ作成できる
			properties: ['openDirectory', 'createDirectory']
		});

		// キャンセルされた、または選択パスが 0 件である
		if (RESULT.canceled || RESULT.filePaths.length === 0) {
			return null;
		}

		return RESULT.filePaths[0];
	});

	// ----------------------------------------------
	// アプリ起動と行メニュー
	// ----------------------------------------------
	ipcMain.handle('app:launch', async (_event, payload: LaunchAppPayload) => {
		// 起動元ウィンドウが無い
		if (!mainWindow) {
			return { success: false, error: 'Main window is not available' };
		}

		return LaunchApp(mainWindow, payload.path, payload.args ?? '', payload.workingDir ?? '', payload.launchBehavior ?? 'stay', payload.name ?? '', payload.runAsAdmin === true);
	});

	ipcMain.handle('app:showContextMenu', async (event): Promise<AppContextMenuAction | null> => {
		// メニューを出すウィンドウ。送信元が取れなければメインウィンドウ
		const WIN = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;

		// ウィンドウが無い、または破棄済みである
		if (!WIN || WIN.isDestroyed()) {
			return null;
		}

		return new Promise((resolve) => {
			// 選択結果を二重に返さない印。未確定は false
			let resolved = false;

			/**
			 * メニュー選択を一度だけ返す
			 * @param {AppContextMenuAction | null} action 選択アクション
			 */
			const COMPLETE = (action: AppContextMenuAction | null) => {
				// すでに結果を返している
				if (resolved) {
					return;
				}

				resolved = true;
				resolve(action);
			};

			// 行に対する操作メニュー
			const MENU = Menu.buildFromTemplate([
				{
					// 通常起動
					label: '起動',
					// 起動を選んだことを一度だけ返す
					click: COMPLETE.bind(null, 'launch')
				},
				{
					// 管理者権限での起動
					label: '管理者として実行',
					// Windows 以外では選べない
					enabled: process.platform === 'win32',
					// キーボードでの管理者起動
					accelerator: 'Ctrl+Shift+Enter',
					// 管理者起動を選んだことを一度だけ返す
					click: COMPLETE.bind(null, 'runAsAdmin')
				},
				{ type: 'separator' },
				{
					// 登録内容の編集
					label: '編集',
					// 編集を選んだことを一度だけ返す
					click: COMPLETE.bind(null, 'edit')
				},
				{
					// 登録の削除
					label: '削除',
					// 削除を選んだことを一度だけ返す
					click: COMPLETE.bind(null, 'delete')
				}
			]);

			MENU.popup({
				// メニューを付けるウィンドウ
				window: WIN,
				// 項目を選ばず閉じたときは未選択
				callback: COMPLETE.bind(null, null)
			});
		});
	});

	// ----------------------------------------------
	// テーマ
	// ----------------------------------------------
	ipcMain.handle('theme:apply', (_event, appearance: 'system' | 'dark' | 'light') => {
		ApplyAppearance(appearance);

		// メインウィンドウがあるときだけタイトルバー色を合わせる
		if (mainWindow) {
			ApplyTitleBarOverlay(mainWindow, appearance);
		}

		return nativeTheme.shouldUseDarkColors;
	});

	ipcMain.handle('theme:shouldUseDarkColors', () => {
		return nativeTheme.shouldUseDarkColors;
	});

	ipcMain.handle('theme:getWindowChromeColors', () => {
		return ResolveWindowChromeColors(GetCurrentAppearance());
	});

	// ----------------------------------------------
	// 保存先と起動中アプリ
	// ----------------------------------------------
	ipcMain.handle('config:get', () => {
		return GetConfigInfo();
	});

	ipcMain.handle('config:getDefaultSettings', () => {
		return GetDefaultSettings();
	});

	ipcMain.handle('config:migrateDataDir', (_event, newDir: string) => {
		// ポータブル実行では保存先を固定している
		if (IsPortableRuntime()) {
			return {
				// 移行しない
				success: false,
				// 利用者へ示す拒否理由
				error: 'ポータブル版ではデータ保存先を変更できません。'
			};
		}

		// 保存先が空、または文字列でない
		if (!newDir || typeof newDir !== 'string') {
			return {
				// 移行しない
				success: false,
				// 利用者へ示す入力不足
				error: '保存先フォルダが指定されていません。'
			};
		}

		// 移行の成否。失敗時は success が false
		const RESULT = MigrateDataDir(newDir);

		// 移行に成功した
		if (RESULT.success) {
			// 移行後のキャッシュ。未読込なら null
			const DATA = GetCachedData();

			// キャッシュが存在する
			if (DATA) {
				void RUNNING_APPS_MONITOR.UpdateRegisteredApps(DATA.apps);
			}
		}

		return RESULT;
	});

	ipcMain.handle('running-apps:getCurrent', () => {
		return RUNNING_APPS_MONITOR.GetCurrentPayload();
	});

	// ----------------------------------------------
	// ウィンドウサイズ
	// ----------------------------------------------
	ipcMain.handle('window:getLimits', (_event, paneCount?: number) => {
		// 2 または 3 以外は 1 ペインとして下限を決める
		const COUNT = paneCount === 2 || paneCount === 3 ? paneCount : 1;

		return GetWindowSizeLimits(mainWindow, COUNT);
	});

	ipcMain.handle('window:getSize', () => {
		// ウィンドウが未生成である
		if (!mainWindow) {
			return null;
		}

		// 現在の幅と高さ。単位は px
		const [WIDTH, HEIGHT] = mainWindow.getSize();

		return { width: WIDTH, height: HEIGHT };
	});

	ipcMain.handle('window:setSize', (_event, width: number, height: number) => {
		// ウィンドウが未生成である
		if (!mainWindow) {
			return null;
		}

		// 保存済みペイン数。未保存は 1
		const PANE_COUNT = GetCachedData()?.settings.paneCount ?? 1;
		// 作業領域に収まる幅と高さの範囲。単位は px
		const LIMITS     = GetWindowSizeLimits(mainWindow, PANE_COUNT);
		// 下限と上限へ丸めたサイズ。単位は px
		const SIZE       = ClampWindowSize(Number(width), Number(height), LIMITS);
		mainWindow.setSize(SIZE.width, SIZE.height);

		return SIZE;
	});

	ipcMain.handle('window:applyLayoutSettings', (_event, paneCount: number) => {
		// ウィンドウが未生成である
		if (!mainWindow) {
			return null;
		}

		// 2 または 3 以外は 1 ペイン。型は PaneCount
		const COUNT     = paneCount === 2 || paneCount === 3 ? (paneCount as PaneCount) : 1;
		// そのペイン数で狭くしない幅。単位は px
		const MIN_WIDTH = GetMinWindowWidthForPaneCount(COUNT);

		mainWindow.setMinimumSize(MIN_WIDTH, MIN_WINDOW_HEIGHT);

		// 適用前の幅と高さ。単位は px
		const [CURRENT_WIDTH, CURRENT_HEIGHT] = mainWindow.getSize();

		// 現在幅が新しい下限を下回っている
		if (CURRENT_WIDTH < MIN_WIDTH) {
			// 作業領域まで含めたサイズ範囲。単位は px
			const LIMITS = GetWindowSizeLimits(mainWindow, COUNT);
			// 下限幅へ広げ、高さも範囲内へ丸めたサイズ。単位は px
			const SIZE   = ClampWindowSize(MIN_WIDTH, CURRENT_HEIGHT, LIMITS);
			mainWindow.setSize(SIZE.width, SIZE.height);

			return {
				// 適用した最小幅。単位は px
				minWidth: MIN_WIDTH,
				// 丸め後の幅。単位は px
				width: SIZE.width,
				// 丸め後の高さ。単位は px
				height: SIZE.height
			};
		}

		return {
			// 適用した最小幅。単位は px
			minWidth: MIN_WIDTH,
			// 変更していない幅。単位は px
			width: CURRENT_WIDTH,
			// 変更していない高さ。単位は px
			height: CURRENT_HEIGHT
		};
	});

	// ----------------------------------------------
	// 終了と OS の色変更
	// ----------------------------------------------
	ipcMain.on('app:close-ready', () => {
		// ウィンドウが無い、または破棄済みである
		if (!mainWindow || mainWindow.isDestroyed()) {
			return;
		}

		PersistCurrentWindowSize(mainWindow);
		mainWindow.destroy();
	});

	nativeTheme.on('updated', () => {
		// 保存済みの外観。未保存は system
		const APPEARANCE = GetCachedData()?.settings.appearance ?? 'system';

		// OS 追従中であり、かつウィンドウが存在する
		if (APPEARANCE === 'system' && mainWindow) {
			ApplyTitleBarOverlay(mainWindow, 'system');
		}

		mainWindow?.webContents.send('theme:updated');
	});

	systemPreferences.on('accent-color-changed', () => {
		SyncWindowChromeColors();
	});

	systemPreferences.on('color-changed', () => {
		SyncWindowChromeColors();
	});

	// ----------------------------------------------
	// レンダラーからのログ
	// ----------------------------------------------
	ipcMain.on('log:write', (_event, payload: { level: LogLevel; message: string; context?: Record<string, unknown> }) => {
		LOGGER.FromRenderer(payload.level, payload.message, payload.context);
	});

	LOGGER.Info('IPC handlers registered');
}

/**
 * ウィンドウのセキュリティ設定を適用する
 * @param {BrowserWindow} win ウィンドウ
 */
export function AttachWindowSecurityHandlers(win: BrowserWindow): void {
	// ----------------------------------------------
	// 新しいウィンドウを開かせない
	// ----------------------------------------------
	win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

	// ----------------------------------------------
	// file 以外への遷移を止める
	// ----------------------------------------------
	win.webContents.on('will-navigate', (event, url) => {
		// 今開いているページ URL。遷移先との比較に使う
		const CURRENT_FILE = win.webContents.getURL();

		// 現在のページと異なり、かつ file:// 以外への遷移である
		if (url !== CURRENT_FILE && !url.startsWith('file://')) {
			event.preventDefault();
		}
	});
}

/**
 * preload スクリプトの絶対パス
 * @returns {string} preload パス
 */
export function GetPreloadPath(): string {
	return PATH.join(__dirname, '..', 'preload', 'preload.js');
}

/**
 * renderer/index.html の絶対パス
 * @returns {string} HTML パス
 */
export function GetRendererIndexPath(): string {
	return PATH.join(__dirname, '..', 'renderer', 'index.html');
}
