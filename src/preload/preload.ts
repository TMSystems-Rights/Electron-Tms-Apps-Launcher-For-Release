/**
 * レンダラーへ launcherApi を公開し、起動前のウィンドウ色とフォーカスを DOM へ当てる
 * ファイルの読み書きは main へ渡し、このファイルは橋渡しだけを行う
 * @file
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';

declare const document: {
	documentElement: {
		classList: {
			add: (className: string) => void;
		};
		style: {
			setProperty: (property: string, value: string) => void;
		};
	};
};

/** 初期ウィンドウクローム色引数 */
const WINDOW_CHROME_COLORS_ARG_PREFIX = '--tms-al-window-chrome-colors=';

/** 初期フォーカス状態引数 */
const WINDOW_FOCUSED_ARG_PREFIX = '--tms-al-window-focused=';

/** CSS HEX 色 */
const CSS_COLOR_HEX_PATTERN = /^#[0-9a-f]{6}$/iu;

/**
 * process.argv から指定 prefix の値を取得する
 * @param {string} prefix 引数 prefix
 * @returns {string | null} 引数値
 */
function ReadAdditionalArgument(prefix: string): string | null {
	// prefix で始まる argv。無いときは undefined で、戻り値は null
	const ARG = process.argv.find((value) => value.startsWith(prefix));

	return ARG ? ARG.slice(prefix.length) : null;
}

/**
 * CSS に渡せる色か判定する
 * @param {unknown} color 色
 * @returns {color is string} 有効なら true
 */
function IsValidCssColor(color: unknown): color is string {
	return typeof color === 'string' && CSS_COLOR_HEX_PATTERN.test(color);
}

/**
 * 初期ウィンドウクローム色を読み込む
 * @returns {Record<string, string> | null} 色定義
 */
function ReadInitialWindowChromeColors(): Record<string, string> | null {
	// URI エンコードされた JSON。argv に無いときは null
	const ENCODED = ReadAdditionalArgument(WINDOW_CHROME_COLORS_ARG_PREFIX);

	// 引数が無い、または空。色は後から IPC で取る
	if (!ENCODED) {
		return null;
	}

	try {
		// ----------------------------------------------
		// デコードしたオブジェクト。キーが欠けていても色は空文字にする
		// ----------------------------------------------
		const PARSED = JSON.parse(decodeURIComponent(ENCODED)) as Record<string, unknown>;

		return {
			// アクティブ背景。#RRGGBB でなければ空文字で未設定
			activeBackground: IsValidCssColor(PARSED.activeBackground) ? PARSED.activeBackground : '',
			// アクティブ文字。#RRGGBB でなければ空文字
			activeText: IsValidCssColor(PARSED.activeText) ? PARSED.activeText : '',
			// 非アクティブ背景。#RRGGBB でなければ空文字
			inactiveBackground: IsValidCssColor(PARSED.inactiveBackground) ? PARSED.inactiveBackground : '',
			// 非アクティブ文字。#RRGGBB でなければ空文字
			inactiveText: IsValidCssColor(PARSED.inactiveText) ? PARSED.inactiveText : ''
		};
	} catch {
		return null;
	}
}

/**
 * 初回 paint 前にウィンドウクローム色を CSS 変数へ反映する
 */
function ApplyInitialWindowChromeStyles(): void {
	// -----------------------------------------------
	// argv の色。無い、または壊れているときは null で何も塗らない
	// -----------------------------------------------
	const COLORS = ReadInitialWindowChromeColors();
	// 文書要素。preload 時点で無いときは何もしない
	const ROOT   = document.documentElement;

	// 色が無いか、文書要素が無いか。どちらかで CSS 変数を置かない。両方あるときだけ書く
	if (!COLORS || !ROOT) {
		return;
	}

	// -----------------------------------------------
	// CSS 変数名と色。空文字の色は後段で書かない
	// -----------------------------------------------
	const COLOR_MAP = {
		// フォーカス中のタイトルバー背景。無効なら空文字
		'--tms-al-titlebar-active-bg': COLORS.activeBackground,
		// フォーカス中のタイトル文字。無効なら空文字
		'--tms-al-titlebar-active-text': COLORS.activeText,
		// 非フォーカスのタイトルバー背景。無効なら空文字
		'--tms-al-titlebar-inactive-bg': COLORS.inactiveBackground,
		// 非フォーカスのタイトル文字。無効なら空文字
		'--tms-al-titlebar-inactive-text': COLORS.inactiveText
	};

	Object.entries(COLOR_MAP).forEach(([property, color]) => {
		// #RRGGBB のときだけ書く。空文字は未設定として飛ばす
		if (IsValidCssColor(color)) {
			ROOT.style.setProperty(property, color);
		}
	});

	// 起動引数が true のときだけフォーカス済みクラスを付ける。false や欠落は付けない
	if (ReadAdditionalArgument(WINDOW_FOCUSED_ARG_PREFIX) === 'true') {
		ROOT.classList.add('tms-al-window-focused');
	}
}

ApplyInitialWindowChromeStyles();

/**
 * レンダラー向け API 定義
 */
const LAUNCHER_API = {
	/**
	 * アプリバージョンを取得する
	 * @returns {Promise<{ version: string }>} バージョン情報
	 */
	GetVersion: () => ipcRenderer.invoke('app:getVersion'),

	/**
	 * 管理者権限で実行中か取得する
	 * @returns {Promise<boolean>} 管理者権限なら true
	 */
	IsAdministrator: () => ipcRenderer.invoke('app:isAdministrator'),

	/**
	 * データを読み込む
	 * @returns {Promise<import('../main/types').LoadDataResult>} 読込結果
	 */
	LoadData: () => ipcRenderer.invoke('data:load'),

	/**
	 * データを保存する
	 * @param {import('../main/types').LauncherData} data 保存データ
	 * @returns {Promise<import('../main/types').SaveResult>} 保存結果
	 */
	SaveData: (data: import('../main/types').LauncherData) => ipcRenderer.invoke('data:save', data),

	/**
	 * キャッシュ済みデータを取得する
	 * @returns {Promise<import('../main/types').LauncherData | null>} データ
	 */
	GetCachedData: () => ipcRenderer.invoke('data:getCached'),

	/**
	 * アイコン Data URL を取得する
	 * @param {string} filePath ファイルパス
	 * @returns {Promise<string | null>} Data URL
	 */
	GetIcon: (filePath: string) => ipcRenderer.invoke('native:getIcon', filePath),

	/**
	 * アプリ名を自動解決する
	 * @param {string} filePath ファイルパス
	 * @returns {Promise<string>} アプリ名
	 */
	ResolveAppName: (filePath: string) => ipcRenderer.invoke('native:resolveAppName', filePath),

	/**
	 * パスが存在するか判定する
	 * @param {string} filePath ファイルパス
	 * @returns {Promise<boolean>} 存在すれば true
	 */
	PathExists: (filePath: string) => ipcRenderer.invoke('native:pathExists', filePath),

	/**
	 * 実行可能パスか判定する
	 * @param {string} filePath ファイルパス
	 * @returns {Promise<boolean>} 有効なら true
	 */
	IsValidExecutablePath: (filePath: string) => ipcRenderer.invoke('native:isValidExecutablePath', filePath),

	/**
	 * 実行ファイル選択ダイアログを開く
	 * @returns {Promise<string | null>} 選択パス
	 */
	OpenExecutableDialog: () => ipcRenderer.invoke('dialog:openExecutable'),

	/**
	 * 画像選択ダイアログを開く
	 * @returns {Promise<string | null>} 選択パス
	 */
	OpenImageDialog: () => ipcRenderer.invoke('dialog:openImage'),

	/**
	 * フォルダ選択ダイアログを開く
	 * @returns {Promise<string | null>} 選択パス
	 */
	OpenDirectoryDialog: () => ipcRenderer.invoke('dialog:openDirectory'),

	/**
	 * ドロップされた File オブジェクトからファイルパスを取得する
	 * @param {File} file ドロップされたファイル
	 * @returns {string} ファイルパス
	 */
	GetPathForFile: (file: File) => webUtils.getPathForFile(file),

	/**
	 * app-config 情報を取得する
	 * @returns {Promise<import('../main/types').ConfigInfo>} 設定情報
	 */
	GetConfig: () => ipcRenderer.invoke('config:get'),

	/**
	 * 既定 settings を取得する
	 * @returns {Promise<import('../main/types').LauncherSettings>} 既定 settings
	 */
	GetDefaultSettings: () => ipcRenderer.invoke('config:getDefaultSettings'),

	/**
	 * dataDir を移行する
	 * @param {string} newDir 新しい dataDir
	 * @returns {Promise<import('../main/types').MigrateDataDirResult>} 移行結果
	 */
	MigrateDataDir: (newDir: string) => ipcRenderer.invoke('config:migrateDataDir', newDir),

	/**
	 * ウィンドウサイズ制限を取得する
	 * @returns {Promise<import('../main/types').WindowSizeLimits>} 制限値
	 */
	GetWindowLimits: (paneCount?: number) => ipcRenderer.invoke('window:getLimits', paneCount),

	/**
	 * ペイン数設定に合わせてウィンドウ制約を適用する
	 * @param {number} paneCount ペイン数
	 * @returns {Promise<{ minWidth: number; width: number; height: number } | null>} 反映後サイズ
	 */
	ApplyLayoutSettings: (paneCount: number) => ipcRenderer.invoke('window:applyLayoutSettings', paneCount),

	/**
	 * 現在のウィンドウサイズを取得する
	 * @returns {Promise<import('../main/types').WindowSize | null>} サイズ
	 */
	GetWindowSize: () => ipcRenderer.invoke('window:getSize'),

	/**
	 * ウィンドウサイズを変更する
	 * @param {number} width 幅
	 * @param {number} height 高さ
	 * @returns {Promise<{ width: number; height: number } | null>} 反映後サイズ
	 */
	SetWindowSize: (width: number, height: number) => ipcRenderer.invoke('window:setSize', width, height),

	/**
	 * アプリを起動する
	 * @param {object} payload 起動パラメータ
	 * @returns {Promise<import('../main/types').LaunchResult>} 起動結果
	 */
	LaunchApp: (payload: import('../main/types').LaunchAppPayload) => ipcRenderer.invoke('app:launch', payload),

	/**
	 * アプリ右クリックメニューを表示する
	 * @returns {Promise<import('../main/types').AppContextMenuAction | null>} 選択結果
	 */
	ShowAppContextMenu: () => ipcRenderer.invoke('app:showContextMenu'),

	/**
	 * 現在の起動中アプリIDを取得する
	 * @returns {Promise<import('../main/types').RunningAppsPayload>} 起動中ID
	 */
	GetRunningApps: () => ipcRenderer.invoke('running-apps:getCurrent'),

	/**
	 * 起動中アプリ変更イベントを購読する
	 * @param {(payload: import('../main/types').RunningAppsPayload) => void} callback コールバック
	 * @returns {() => void} 購読解除関数
	 */
	OnRunningAppsChanged: (callback: (payload: import('../main/types').RunningAppsPayload) => void) => {
		/** 起動中アプリ変更通知リスナー */
		const LISTENER = (_event: Electron.IpcRendererEvent, payload: import('../main/types').RunningAppsPayload) => callback(payload);
		ipcRenderer.on('running-apps:changed', LISTENER);

		return () => {
			ipcRenderer.removeListener('running-apps:changed', LISTENER);
		};
	},

	/**
	 * テーマを適用する
	 * @param {'system' | 'dark' | 'light'} appearance 外観
	 * @returns {Promise<boolean>} ダークカラー使用時 true
	 */
	ApplyTheme: (appearance: 'system' | 'dark' | 'light') => ipcRenderer.invoke('theme:apply', appearance),

	/**
	 * 現在ダークカラーか取得する
	 * @returns {Promise<boolean>} ダークなら true
	 */
	ShouldUseDarkColors: () => ipcRenderer.invoke('theme:shouldUseDarkColors'),

	/**
	 * ウィンドウヘッダ用のシステム色を取得する
	 * @returns {Promise<import('../main/window').WindowChromeColors>} クローム色
	 */
	GetWindowChromeColors: () => ipcRenderer.invoke('theme:getWindowChromeColors'),

	/**
	 * ログをメインプロセスへ送信する
	 * @param {'ERROR' | 'WARN' | 'INFO' | 'DEBUG'} level ログレベル
	 * @param {string} message メッセージ
	 * @param {Record<string, unknown>} [context] コンテキスト
	 */
	WriteLog: (level: 'ERROR' | 'WARN' | 'INFO' | 'DEBUG', message: string, context?: Record<string, unknown>) => {
		ipcRenderer.send('log:write', {
			// レンダラーが指定したレベル。空にはしない
			level,
			// 本文。空でも送る
			message,
			// 追加情報。未指定のときは undefined のまま
			context
		});
	},

	/**
	 * テーマ変更イベントを購読する
	 * @param {() => void} callback コールバック
	 * @returns {() => void} 購読解除関数
	 */
	OnThemeChanged: (callback: () => void) => {
		/** テーマ更新時に呼び出すリスナー */
		const LISTENER = () => callback();
		ipcRenderer.on('theme:updated', LISTENER);

		return () => {
			ipcRenderer.removeListener('theme:updated', LISTENER);
		};
	},

	/**
	 * ウィンドウフォーカス変更イベントを購読する
	 * @param {(focused: boolean) => void} callback コールバック
	 * @returns {() => void} 購読解除関数
	 */
	OnWindowFocusChanged: (callback: (focused: boolean) => void) => {
		/** フォーカス更新時に呼び出すリスナー */
		const LISTENER = (_event: Electron.IpcRendererEvent, focused: boolean) => callback(focused);
		ipcRenderer.on('window:focus-changed', LISTENER);

		return () => {
			ipcRenderer.removeListener('window:focus-changed', LISTENER);
		};
	},

	/**
	 * 更新を手動確認する
	 * @returns {Promise<import('../main/types').UpdateCheckResult>} 確認結果
	 */
	CheckForUpdates: () => ipcRenderer.invoke('update:check'),

	/**
	 * 更新状態イベントを購読する
	 * @param {(payload: import('../main/types').UpdateStatusPayload) => void} callback コールバック
	 * @returns {() => void} 購読解除関数
	 */
	OnUpdateStatus: (callback: (payload: import('../main/types').UpdateStatusPayload) => void) => {
		/** 更新状態通知リスナー */
		const LISTENER = (_event: Electron.IpcRendererEvent, payload: import('../main/types').UpdateStatusPayload) => callback(payload);
		ipcRenderer.on('update:status', LISTENER);

		return () => {
			ipcRenderer.removeListener('update:status', LISTENER);
		};
	},

	/**
	 * 終了前イベントを購読する
	 * @param {() => void | Promise<void>} callback コールバック
	 * @returns {() => void} 購読解除関数
	 */
	OnBeforeClose: (callback: () => void | Promise<void>) => {
		/** 終了前通知リスナー */
		const LISTENER = () => {
			void callback();
		};
		ipcRenderer.on('app:before-close', LISTENER);

		return () => {
			ipcRenderer.removeListener('app:before-close', LISTENER);
		};
	},

	/**
	 * 終了前処理完了をメインプロセスへ通知する
	 */
	NotifyCloseReady: () => {
		ipcRenderer.send('app:close-ready');
	}
};

contextBridge.exposeInMainWorld('launcherApi', LAUNCHER_API);

/** 画面へ公開する launcherApi の型 */
export type LauncherApi = typeof LAUNCHER_API;
