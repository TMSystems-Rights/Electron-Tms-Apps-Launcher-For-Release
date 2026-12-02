/**
 * タスクバー上のプロセスを定期的に列挙し、登録アプリの id へ突き合わせる
 * 一致ルールは running-apps-match に渡し、このファイルは監視の開始と通知を持つ
 * @file
 */
import FS from 'node:fs';
import PATH from 'node:path';
import { execFile } from 'node:child_process';
import { app, BrowserWindow } from 'electron';
import { LOGGER } from './logger';
import { NormalizeExecutablePath, ReadShortcut } from './native';
import { AreSameAppIds, GetBatchLaunchExecutable, GetProfileDirectory, IsWindowsAppAliasPath, MatchRunningAppIds } from './running-apps-match';
import type { ResolvedRegisteredApp } from './running-apps-match';
import type { LauncherApp, RunningAppsPayload, TaskbarAppProcess } from './types';

/** 起動中プロセスを列挙する間隔。単位はミリ秒 */
const POLL_INTERVAL_MS             = 3000;
/** 列挙スクリプトの待ち時間。単位はミリ秒 */
const ENUMERATION_TIMEOUT_MS       = 10000;
/** ショートカット識別スクリプトの待ち時間。単位はミリ秒 */
const SHORTCUT_IDENTITY_TIMEOUT_MS = 20000;

/**
 * PowerShell列挙スクリプトのパスを取得する
 * @returns {string} スクリプト絶対パス
 */
function GetEnumerationScriptPath(): string {
	return app.isPackaged ? PATH.join(process.resourcesPath, 'get-taskbar-apps.ps1') : PATH.join(app.getAppPath(), 'resources', 'get-taskbar-apps.ps1');
}

/**
 * PIDLショートカット識別スクリプトのパスを取得する
 * @returns {string} スクリプト絶対パス
 */
function GetShortcutIdentityScriptPath(): string {
	return app.isPackaged ? PATH.join(process.resourcesPath, 'get-shortcut-identity.ps1') : PATH.join(app.getAppPath(), 'resources', 'get-shortcut-identity.ps1');
}

/**
 * Windows PowerShellの実行ファイルパスを取得する
 * @returns {string} powershell.exeパス
 */
function GetPowerShellPath(): string {
	// SystemRoot、WINDIR、どちらも無ければ C:\Windows
	const WINDOWS_DIR = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';

	return PATH.join(WINDOWS_DIR, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * タスクバー対象プロセスを列挙する
 * @returns {Promise<TaskbarAppProcess[]>} プロセス一覧
 */
export function EnumerateTaskbarProcesses(): Promise<TaskbarAppProcess[]> {
	// Windows 以外ではタスクバーを列挙しない
	if (process.platform !== 'win32') {
		return Promise.resolve([]);
	}

	return new Promise((resolve, reject) => {
		execFile(
			GetPowerShellPath(),
			['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', GetEnumerationScriptPath()],
			{
				// 標準出力の文字コード
				encoding: 'utf8',
				// 列挙の待ち時間。単位はミリ秒
				timeout: ENUMERATION_TIMEOUT_MS,
				// コンソールウィンドウを出さない
				windowsHide: true
			},
			(error, stdout) => {
				// プロセス起動またはタイムアウトに失敗した
				if (error) {
					reject(error);
					return;
				}

				try {
					// JSON の根。空出力は空配列として扱う
					const PARSED: unknown = JSON.parse(stdout.trim() || '[]');
					// 配列でなければ 1 件の配列にそろえる
					const VALUES          = Array.isArray(PARSED) ? PARSED : [PARSED];
					// pid と実行パスを持つ要素だけ
					const PROCESSES       = VALUES.filter((value): value is TaskbarAppProcess => {
						// null、またはオブジェクトでない
						if (!value || typeof value !== 'object') {
							return false;
						}

						// 必須フィールドの有無を見る途中形
						const CANDIDATE = value as Partial<TaskbarAppProcess>;

						return Number.isInteger(CANDIDATE.pid) && typeof CANDIDATE.processName === 'string' && typeof CANDIDATE.executablePath === 'string' && CANDIDATE.executablePath.length > 0;
					});

					resolve(
						PROCESSES.map((processInfo) => ({
							...processInfo,
							// コマンドライン。文字列でなければ空
							commandLine: typeof processInfo.commandLine === 'string' ? processInfo.commandLine : '',
							// ウィンドウタイトル。文字列でなければ空
							windowTitle: typeof processInfo.windowTitle === 'string' ? processInfo.windowTitle : '',
							// AppUserModelID。文字列でなければ空
							appUserModelId: typeof processInfo.appUserModelId === 'string' ? processInfo.appUserModelId : ''
						}))
					);
				} catch (parseError) {
					reject(parseError);
				}
			}
		);
	});
}

/**
 * PIDLショートカットのShell識別子を一括取得する
 * @param {string[]} shortcutPaths ショートカットパス
 * @returns {Promise<Map<string, { targetParsingPath: string; appUserModelId: string; resolvedExecutablePath: string; displayName: string }>>} パス別Shell識別情報
 */
function GetShortcutIdentities(shortcutPaths: string[]): Promise<
	Map<
		string,
		{
			targetParsingPath: string;
			appUserModelId: string;
			resolvedExecutablePath: string;
			displayName: string;
		}
	>
> {
	// 識別するショートカットが無い
	if (shortcutPaths.length === 0) {
		return Promise.resolve(new Map());
	}

	return new Promise((resolve) => {
		execFile(
			GetPowerShellPath(),
			['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', GetShortcutIdentityScriptPath(), '-ShortcutPathsBase64', Buffer.from(JSON.stringify(shortcutPaths), 'utf8').toString('base64')],
			{
				// 標準出力の文字コード
				encoding: 'utf8',
				// 標準出力の上限。単位はバイト
				maxBuffer: 10 * 1024 * 1024,
				// 識別の待ち時間。単位はミリ秒
				timeout: SHORTCUT_IDENTITY_TIMEOUT_MS,
				// コンソールウィンドウを出さない
				windowsHide: true
			},
			(error, stdout) => {
				// プロセス起動またはタイムアウトに失敗した
				if (error) {
					LOGGER.Warn('Shortcut identity extraction failed', {
						// 渡したショートカットの件数
						count: shortcutPaths.length,
						// 失敗理由
						error: error.message
					});
					resolve(new Map());
					return;
				}

				try {
					// JSON の根。空出力は空配列として扱う
					const PARSED: unknown        = JSON.parse(stdout.trim() || '[]');
					// 配列でなければ 1 件の配列にそろえる
					const VALUES                 = Array.isArray(PARSED) ? PARSED : [PARSED];
					// 小文字パスをキーにした識別結果。失敗行も含む
					const IDENTITIES             = new Map<
						string,
						{
							targetParsingPath: string;
							appUserModelId: string;
							resolvedExecutablePath: string;
							displayName: string;
						}
					>();
					// エラー文字列があったショートカット。無ければ空
					const FAILED_PATHS: string[] = [];

					for (const VALUE of VALUES) {
						// null、またはオブジェクトでない
						if (!VALUE || typeof VALUE !== 'object') {
							continue;
						}

						// スクリプトが返した 1 件。欠落フィールドは unknown
						const IDENTITY = VALUE as {
							shortcutPath?: unknown;
							targetParsingPath?: unknown;
							appUserModelId?: unknown;
							resolvedExecutablePath?: unknown;
							displayName?: unknown;
							error?: unknown;
						};

						// どのショートカットか分からない
						if (typeof IDENTITY.shortcutPath !== 'string') {
							continue;
						}

						// エラー文字列があり、かつ空でない
						if (typeof IDENTITY.error === 'string' && IDENTITY.error) {
							FAILED_PATHS.push(IDENTITY.shortcutPath);
						}

						IDENTITIES.set(NormalizeExecutablePath(IDENTITY.shortcutPath).toLowerCase(), {
							// Shell の解析パス。無ければ空
							targetParsingPath: typeof IDENTITY.targetParsingPath === 'string' ? IDENTITY.targetParsingPath : '',
							// AppUserModelID。無ければ空
							appUserModelId: typeof IDENTITY.appUserModelId === 'string' ? IDENTITY.appUserModelId : '',
							// 解決した exe。無ければ空
							resolvedExecutablePath: typeof IDENTITY.resolvedExecutablePath === 'string' ? IDENTITY.resolvedExecutablePath : '',
							// 表示名。無ければ空
							displayName: typeof IDENTITY.displayName === 'string' ? IDENTITY.displayName : ''
						});
					}

					// 解決できなかったショートカットがある
					if (FAILED_PATHS.length > 0) {
						LOGGER.Warn('Some shortcut identities could not be resolved', {
							// 失敗件数
							count: FAILED_PATHS.length,
							// 失敗したショートカット
							paths: FAILED_PATHS
						});
					}

					resolve(IDENTITIES);
				} catch {
					resolve(new Map());
				}
			}
		);
	});
}

/**
 * Shell既知フォルダー形式の実行パスを物理パスへ変換する
 * @param {string} targetParsingPath Shell識別子
 * @returns {string} 実行パス。AUMIDの場合は空文字
 */
function ResolveParsingPathExecutable(targetParsingPath: string): string {
	// 前後空白を除いた Shell 識別子。空なら変換しない
	const VALUE = targetParsingPath.trim();

	// すでに絶対パスの exe である
	if (PATH.win32.isAbsolute(VALUE) && PATH.extname(VALUE).toLowerCase() === '.exe') {
		return VALUE;
	}

	// 既知フォルダー GUID から物理フォルダへの対応。環境変数が無いときは標準パス
	const KNOWN_FOLDERS: Record<string, string> = {
		// Program Files
		'{6d809377-6af0-444b-8957-a3773f02200e}': process.env.ProgramW6432 ?? process.env.ProgramFiles ?? 'C:\\Program Files',
		// Program Files (x86)
		'{7c5a40ef-a0fb-4bfc-874a-c0f2e0b9fa8e}': process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
	};
	// GUID と相対パスの区切り。無ければ -1
	const SEPARATOR_INDEX                       = VALUE.indexOf('\\');

	// フォルダ GUID だけで、相対パスが無い
	if (SEPARATOR_INDEX < 0) {
		return '';
	}

	// 小文字の GUID
	const ROOT      = VALUE.slice(0, SEPARATOR_INDEX).toLowerCase();
	// GUID より後ろの相対パス
	const REMAINDER = VALUE.slice(SEPARATOR_INDEX + 1);
	// 既知フォルダーの物理パス。未知の GUID は undefined
	const BASE      = KNOWN_FOLDERS[ROOT];

	// 既知フォルダーでない、または相対パスが exe でない
	if (!BASE || PATH.extname(REMAINDER).toLowerCase() !== '.exe') {
		return '';
	}

	return PATH.win32.join(BASE, REMAINDER);
}

/**
 * ショートカット引数から起動対象スクリプトを抽出する
 * @param {string} target ショートカットターゲット
 * @param {string} args ショートカット引数
 * @returns {string} スクリプトパス
 */
function GetScriptPath(target: string, args: string): string {
	// bat / cmd / ps1 / vbs / js を見る正規表現
	const SCRIPT_EXTENSIONS = /\.(?:bat|cmd|ps1|vbs|js)$/i;

	// ターゲット自身がスクリプトである
	if (SCRIPT_EXTENSIONS.test(target)) {
		return target;
	}

	// 引数内のクォートされた絶対パス。無ければ null
	const QUOTED = args.match(/"([a-z]:\\[^"\r\n]+\.(?:bat|cmd|ps1|vbs|js))"/i);

	// クォートされたスクリプトパスがある
	if (QUOTED?.[1]) {
		return QUOTED[1];
	}

	// クォートされていない絶対パス。無ければ null
	const UNQUOTED = args.match(/([a-z]:\\[^\r\n]+?\.(?:bat|cmd|ps1|vbs|js))(?:\s|$)/i);

	return UNQUOTED?.[1]?.trim() ?? '';
}

/**
 * batch から代表的な起動 exe を抽出する
 * @param {string} scriptPath batch パス
 * @returns {string} 起動 exe パス
 */
function GetScriptLaunchExecutable(scriptPath: string): string {
	// 拡張子。小文字
	const EXTENSION = PATH.extname(scriptPath).toLowerCase();

	// バッチ以外は起動 exe を読まない
	if (EXTENSION !== '.bat' && EXTENSION !== '.cmd') {
		return '';
	}

	try {
		// ファイル内の start から得た exe。ファイルが無ければ空
		const EXECUTABLE_PATH = GetBatchLaunchExecutable(FS.readFileSync(scriptPath, 'utf8'));

		return EXECUTABLE_PATH && FS.existsSync(EXECUTABLE_PATH) ? EXECUTABLE_PATH : '';
	} catch {
		return '';
	}
}

/**
 * ChromiumのLocal Stateからプロファイル表示名を取得する
 * @param {string} executablePath ブラウザ実行パス
 * @param {string} profileDirectory プロファイルディレクトリ
 * @param {string} localAppData LOCALAPPDATA
 * @returns {string[]} ウィンドウタイトル照合に使う表示名
 */
function GetChromiumProfileNames(executablePath: string, profileDirectory: string, localAppData: string): string[] {
	// プロファイル名も LOCALAPPDATA も無い
	if (!profileDirectory || !localAppData) {
		return [];
	}

	// ブラウザごとの Local State 相対パス。対象外の exe は未定義
	const LOCAL_STATE_RELATIVE_PATHS: Record<string, string[]> = {
		// Chrome の Local State
		'chrome.exe': ['Google', 'Chrome', 'User Data', 'Local State'],
		// Edge の Local State
		'msedge.exe': ['Microsoft', 'Edge', 'User Data', 'Local State']
	};
	// この exe の相対パス。Chrome / Edge 以外は undefined
	const RELATIVE_PATH                                        = LOCAL_STATE_RELATIVE_PATHS[PATH.win32.basename(executablePath).toLowerCase()];

	// Chrome でも Edge でもない
	if (!RELATIVE_PATH) {
		return [];
	}

	try {
		// Local State の絶対パス
		const LOCAL_STATE_PATH = PATH.win32.join(localAppData, ...RELATIVE_PATH);
		// Local State の JSON。読めなければ catch で空配列
		const PARSED           = JSON.parse(FS.readFileSync(LOCAL_STATE_PATH, 'utf8')) as {
			profile?: {
				info_cache?: Record<
					string,
					{
						name?: unknown;
						shortcut_name?: unknown;
					}
				>;
			};
		};
		// プロファイル辞書。欠落時は空オブジェクト
		const INFO_CACHE       = PARSED.profile?.info_cache ?? {};
		// 大文字小文字を無視して一致したキー。無ければ undefined
		const PROFILE_KEY      = Object.keys(INFO_CACHE).find((key) => key.toLowerCase() === profileDirectory.toLowerCase());
		// 一致したプロファイル。無ければ undefined
		const PROFILE          = PROFILE_KEY ? INFO_CACHE[PROFILE_KEY] : undefined;
		// 表示名とショートカット名。空文字は除く
		const NAMES            = [PROFILE?.name, PROFILE?.shortcut_name].filter((value): value is string => typeof value === 'string' && Boolean(value.trim())).map((value) => value.trim());

		return [...new Map(NAMES.map((value) => [value.normalize('NFKC').toLowerCase(), value])).values()];
	} catch {
		return [];
	}
}

/** 起動中アプリ監視サービス */
class RunningAppsMonitor {
	/** 通知先ウィンドウ。未設定は null */
	private window: BrowserWindow | null = null;
	/** 照合に使う解決済み登録アプリ。未反映は空 */
	private registeredApps: ResolvedRegisteredApp[] = [];
	/** 直近に通知した起動中アプリ ID。未検出は空 */
	private currentAppIds: string[] = [];
	/** 定期更新のタイマー。停止中は null */
	private interval: NodeJS.Timeout | null = null;
	/** 列挙が進行中なら true。重なりを防ぐ */
	private inFlight = false;
	/** 連続失敗回数。成功で 0 に戻す */
	private consecutiveFailures = 0;
	/** 登録更新の世代。古い完了を捨てる */
	private updateGeneration = 0;
	/** 前回ログした診断内容。同じなら再出力しない。未出力は空 */
	private lastDiagnosticSignature = '';

	/**
	 * 通知先ウィンドウを設定する
	 * @param {BrowserWindow | null} window 通知先
	 */
	SetWindow(window: BrowserWindow | null): void {
		this.window = window;
	}

	/**
	 * 登録アプリを解決して監視対象へ反映する
	 * @param {LauncherApp[]} apps 登録アプリ
	 * @returns {Promise<void>}
	 */
	async UpdateRegisteredApps(apps: LauncherApp[]): Promise<void> {
		// ----------------------------------------------
		// ショートカットを読み、監視対象へ解決する
		// ----------------------------------------------
		// この更新の世代。完了時に古くなっていれば捨てる
		const GENERATION       = ++this.updateGeneration;
		// 解決開始時刻。ミリ秒
		const STARTED_AT       = Date.now();
		// LOCALAPPDATA。未設定は空でエイリアス判定をしない
		const LOCAL_APP_DATA   = process.env.LOCALAPPDATA ?? '';
		// 小文字パスから読んだショートカット。未読込のキーは無い
		const SHORTCUT_BY_PATH = new Map<string, Awaited<ReturnType<typeof ReadShortcut>>>();

		await Promise.all(
			apps.map(async (launcherApp) => {
				// 正規化した登録パス。空なら拡張子も空
				const REGISTERED_PATH = NormalizeExecutablePath(launcherApp.path);

				// ショートカットである
				if (PATH.extname(REGISTERED_PATH).toLowerCase() === '.lnk') {
					SHORTCUT_BY_PATH.set(REGISTERED_PATH.toLowerCase(), await ReadShortcut(REGISTERED_PATH, { failureLogMode: 'once' }));
				}
			})
		);

		// ターゲットが exe でないショートカット。Shell 識別が必要
		const UNRESOLVED_SHORTCUT_PATHS = [...SHORTCUT_BY_PATH.entries()].filter(([, shortcut]) => PATH.extname(shortcut?.target ?? '').toLowerCase() !== '.exe').map(([shortcutPath]) => shortcutPath);
		// パスごとの Shell 識別。失敗時は空の Map
		const SHORTCUT_IDENTITIES       = await GetShortcutIdentities(UNRESOLVED_SHORTCUT_PATHS);
		// 監視対象。exe / lnk 以外は null
		const RESOLVED                  = apps.map((launcherApp): ResolvedRegisteredApp | null => {
			// 正規化した登録パス
			const REGISTERED_PATH = NormalizeExecutablePath(launcherApp.path);
			// 拡張子。小文字
			const EXTENSION       = PATH.extname(REGISTERED_PATH).toLowerCase();

			// 実行ファイルを直接登録している
			if (EXTENSION === '.exe') {
				// Chromium のプロファイルディレクトリ。引数に無ければ空
				const PROFILE_DIRECTORY = GetProfileDirectory(launcherApp.args);

				return {
					// ランチャー上の ID
					id: launcherApp.id,
					// 表示名
					name: launcherApp.name,
					// 比較に使う実行ファイル
					executablePath: REGISTERED_PATH,
					// WindowsApps のエイリアスならファイル名だけでも一致させてよい
					allowAliasFileNameFallback: IsWindowsAppAliasPath(REGISTERED_PATH, LOCAL_APP_DATA),
					// プロファイルディレクトリ。無ければ空
					profileDirectory: PROFILE_DIRECTORY,
					// タイトル照合用の表示名。対象外ブラウザは空
					profileNames: GetChromiumProfileNames(REGISTERED_PATH, PROFILE_DIRECTORY, LOCAL_APP_DATA)
				};
			}

			// exe でもショートカットでもない
			if (EXTENSION !== '.lnk') {
				return null;
			}

			// 先に読んだショートカット。未読込は null
			const SHORTCUT = SHORTCUT_BY_PATH.get(REGISTERED_PATH.toLowerCase()) ?? null;
			// リンク先。未解決は空
			const TARGET   = SHORTCUT?.target ?? '';

			// リンク先が exe である
			if (PATH.extname(TARGET).toLowerCase() === '.exe') {
				// ショートカット引数。未設定は空
				const SHORTCUT_ARGS     = SHORTCUT?.args ?? '';
				// 引数に含まれるスクリプト。無ければ空
				const SCRIPT_PATH       = GetScriptPath(TARGET, SHORTCUT_ARGS);
				// バッチが起動する exe。読めなければ空
				const SCRIPT_EXECUTABLE = GetScriptLaunchExecutable(SCRIPT_PATH);
				// バッチの exe を優先し、無ければリンク先
				const EXECUTABLE_PATH   = SCRIPT_EXECUTABLE || TARGET;
				// 引数内のプロファイル。無ければ空
				const PROFILE_DIRECTORY = GetProfileDirectory(SHORTCUT_ARGS);

				return {
					// ランチャー上の ID
					id: launcherApp.id,
					// 表示名
					name: launcherApp.name,
					// 比較に使う実行ファイル
					executablePath: EXECUTABLE_PATH,
					// WindowsApps のエイリアスならファイル名だけでも一致させてよい
					allowAliasFileNameFallback: IsWindowsAppAliasPath(EXECUTABLE_PATH, LOCAL_APP_DATA),
					// プロファイルディレクトリ。無ければ空
					profileDirectory: PROFILE_DIRECTORY,
					// タイトル照合用の表示名。対象外ブラウザは空
					profileNames: GetChromiumProfileNames(EXECUTABLE_PATH, PROFILE_DIRECTORY, LOCAL_APP_DATA),
					// ショートカットの AUMID。無ければ未設定
					appUserModelId: SHORTCUT?.appUserModelId || undefined,
					// スクリプト経由なら登録名、AUMID があればファイル名。どちらも無ければ未設定
					windowTitle: SCRIPT_PATH ? launcherApp.name : SHORTCUT?.appUserModelId ? PATH.basename(REGISTERED_PATH, PATH.extname(REGISTERED_PATH)) : undefined
				};
			}

			// Shell 識別。未取得の項目は空
			const IDENTITY            = SHORTCUT_IDENTITIES.get(REGISTERED_PATH.toLowerCase()) ?? {
				// 解析パス。未取得は空
				targetParsingPath: '',
				// AppUserModelID。未取得は空
				appUserModelId: '',
				// 解決した exe。未取得は空
				resolvedExecutablePath: '',
				// 表示名。未取得は空
				displayName: ''
			};
			// Shell の解析パス。空なら AUMID だけの可能性がある
			const TARGET_PARSING_PATH = IDENTITY.targetParsingPath;
			// 解決済み exe。無ければ既知フォルダーから組み立てる。それでも無ければ空
			const PARSED_EXECUTABLE   = IDENTITY.resolvedExecutablePath || ResolveParsingPathExecutable(TARGET_PARSING_PATH);

			// 物理 exe に落とせる
			if (PARSED_EXECUTABLE) {
				return {
					// ランチャー上の ID
					id: launcherApp.id,
					// 表示名
					name: launcherApp.name,
					// 比較に使う実行ファイル
					executablePath: PARSED_EXECUTABLE,
					// WindowsApps のエイリアスならファイル名だけでも一致させてよい
					allowAliasFileNameFallback: IsWindowsAppAliasPath(PARSED_EXECUTABLE, LOCAL_APP_DATA),
					// Shell が返した AUMID。無ければ未設定
					appUserModelId: IDENTITY.appUserModelId || undefined,
					// Shell の表示名。無ければ登録名
					windowTitle: IDENTITY.displayName || launcherApp.name
				};
			}

			// 解析パスも無い
			if (!TARGET_PARSING_PATH) {
				return null;
			}

			return {
				// ランチャー上の ID
				id: launcherApp.id,
				// 表示名
				name: launcherApp.name,
				// exe パスは不明
				executablePath: '',
				// パスが空なのでファイル名比較はしない
				allowAliasFileNameFallback: false,
				// AUMID。無ければ解析パスを識別子にする
				appUserModelId: IDENTITY.appUserModelId || TARGET_PARSING_PATH,
				// Shell の表示名。無ければ登録名
				windowTitle: IDENTITY.displayName || launcherApp.name
			};
		});

		// 新しい登録更新が始まっており、かつこの結果は古い
		if (GENERATION !== this.updateGeneration) {
			return;
		}

		this.registeredApps = RESOLVED.filter((value): value is ResolvedRegisteredApp => value !== null);
		LOGGER.Info('Running app registrations resolved', {
			// 解決にかかった時間。単位はミリ秒
			durationMs: Date.now() - STARTED_AT,
			// Shell 識別へ渡したショートカット件数
			shortcutIdentityCount: UNRESOLVED_SHORTCUT_PATHS.length,
			// 解決後の監視対象
			apps: this.registeredApps.map((registeredApp) => ({
				// ランチャー上の ID
				id: registeredApp.id,
				// 表示名
				name: registeredApp.name,
				// 比較に使う実行ファイル。不明なら空
				executablePath: registeredApp.executablePath,
				// プロファイルディレクトリ。無ければ空
				profileDirectory: registeredApp.profileDirectory ?? '',
				// プロファイル表示名。無ければ空
				profileNames: registeredApp.profileNames ?? [],
				// AUMID。無ければ空
				appUserModelId: registeredApp.appUserModelId ?? '',
				// 照合タイトル。無ければ空
				windowTitle: registeredApp.windowTitle ?? '',
				// ファイル名だけでも一致させてよいか
				allowAliasFileNameFallback: registeredApp.allowAliasFileNameFallback
			}))
		});
		void this.Refresh();
	}

	/** 監視を開始する */
	Start(): void {
		// すでに監視中、または Windows 以外である
		if (this.interval || process.platform !== 'win32') {
			return;
		}

		this.interval = setInterval(() => {
			void this.Refresh();
		}, POLL_INTERVAL_MS);
		void this.Refresh();
	}

	/** 監視を停止する */
	Stop(): void {
		// タイマーが動いている
		if (this.interval) {
			clearInterval(this.interval);
			this.interval = null;
		}
	}

	/**
	 * 現在の起動中状態を取得する
	 * @returns {RunningAppsPayload} 起動中ID
	 */
	GetCurrentPayload(): RunningAppsPayload {
		return { appIds: [...this.currentAppIds] };
	}

	/** 即時更新する */
	async Refresh(): Promise<void> {
		// ----------------------------------------------
		// 列挙して、変化があれば通知する
		// ----------------------------------------------
		// 列挙が進行中、または Windows 以外である
		if (this.inFlight || process.platform !== 'win32') {
			return;
		}

		this.inFlight = true;

		try {
			// 今回見えたタスクバー対象。失敗時は catch へ落ちる
			const PROCESSES = await EnumerateTaskbarProcesses();
			// 登録アプリと一致した ID
			const NEXT_IDS  = MatchRunningAppIds(this.registeredApps, PROCESSES);

			this.LogDiagnosticSnapshot(PROCESSES, NEXT_IDS);

			// 直前まで失敗が続いていた
			if (this.consecutiveFailures > 0) {
				LOGGER.Info('Running app monitor recovered', {
					// 回復前の連続失敗回数
					failures: this.consecutiveFailures
				});
			}

			this.consecutiveFailures = 0;
			this.PublishIfChanged(NEXT_IDS);
		} catch (error) {
			this.consecutiveFailures += 1;
			// 終了コードとシグナルを読むための失敗オブジェクト
			const FAILURE             = error as Error & {
				code?: string | number;
				killed?: boolean;
				signal?: string;
			};

			// 初回、または 10 回ごとの失敗である
			if (this.consecutiveFailures === 1 || this.consecutiveFailures % 10 === 0) {
				LOGGER.Warn('Running app monitor failed', {
					// ここまでの連続失敗回数
					consecutiveFailures: this.consecutiveFailures,
					// 失敗理由。Error 以外は文字列化する
					error: error instanceof Error ? error.message : String(error),
					// プロセスの終了コード。無ければ空
					code: FAILURE.code ?? '',
					// タイムアウトなどで殺されたか。不明なら false
					killed: FAILURE.killed ?? false,
					// 終了シグナル。無ければ空
					signal: FAILURE.signal ?? ''
				});
			}

			// 3 回以上続いたので起動中表示を空にする
			if (this.consecutiveFailures >= 3) {
				this.PublishIfChanged([]);
			}
		} finally {
			this.inFlight = false;
		}
	}

	/**
	 * 関連候補の実測識別情報を変化時だけログへ出力する
	 * @param {TaskbarAppProcess[]} processes タスクバー対象プロセス
	 * @param {string[]} matchedAppIds 一致した登録アプリID
	 */
	private LogDiagnosticSnapshot(processes: TaskbarAppProcess[], matchedAppIds: string[]): void {
		// 登録アプリの実行ファイル名。空名は除く
		const EXECUTABLE_NAMES                       = new Set(this.registeredApps.map((registeredApp) => PATH.win32.basename(registeredApp.executablePath).toLowerCase()).filter(Boolean));
		// 登録アプリの AUMID。未設定は除く
		const APP_USER_MODEL_IDS                     = new Set(this.registeredApps.map((registeredApp) => registeredApp.appUserModelId?.toLowerCase() ?? '').filter(Boolean));
		// 登録アプリの照合タイトル。未設定は除く
		const WINDOW_TITLES                          = this.registeredApps.map((registeredApp) => registeredApp.windowTitle?.normalize('NFKC').toLowerCase() ?? '').filter(Boolean);
		// 登録アプリと関係がありそうなウィンドウ。無ければ空
		const CANDIDATE_WINDOWS: TaskbarAppProcess[] = [];
		// それ以外のウィンドウ。無ければ空
		const OTHER_WINDOWS: TaskbarAppProcess[]     = [];

		for (const PROCESS_INFO of processes) {
			// 比較用の実行ファイル名。小文字
			const EXECUTABLE_NAME   = PATH.win32.basename(PROCESS_INFO.executablePath).toLowerCase();
			// 比較用の AUMID。小文字
			const APP_USER_MODEL_ID = PROCESS_INFO.appUserModelId.toLowerCase();
			// 比較用のウィンドウタイトル
			const WINDOW_TITLE      = PROCESS_INFO.windowTitle.normalize('NFKC').toLowerCase();
			// ファイル名、AUMID、タイトルのどれかが登録と重なる
			const IS_CANDIDATE      = EXECUTABLE_NAMES.has(EXECUTABLE_NAME) || APP_USER_MODEL_IDS.has(APP_USER_MODEL_ID) || WINDOW_TITLES.some((title) => WINDOW_TITLE.includes(title));

			(IS_CANDIDATE ? CANDIDATE_WINDOWS : OTHER_WINDOWS).push(PROCESS_INFO);
		}

		// 候補ウィンドウのログ用フィールド
		const WINDOWS                 = CANDIDATE_WINDOWS.map((processInfo) => ({
			// プロセス ID
			pid: processInfo.pid,
			// プロセス名
			processName: processInfo.processName,
			// 実行ファイル
			executablePath: processInfo.executablePath,
			// コマンドラインのプロファイル。無ければ空
			profileDirectory: GetProfileDirectory(processInfo.commandLine),
			// ウィンドウタイトル
			windowTitle: processInfo.windowTitle,
			// AppUserModelID
			appUserModelId: processInfo.appUserModelId
		}));
		// 候補以外の識別情報。件数を抑えるため項目を減らす
		const OTHER_WINDOW_IDENTITIES = OTHER_WINDOWS.map((processInfo) => ({
			// プロセス ID
			pid: processInfo.pid,
			// プロセス名
			processName: processInfo.processName,
			// 実行ファイル
			executablePath: processInfo.executablePath,
			// AppUserModelID
			appUserModelId: processInfo.appUserModelId
		}));
		// 前回と比べる診断内容。同じならログしない
		const SIGNATURE               = JSON.stringify({ windows: WINDOWS, otherWindowIdentities: OTHER_WINDOW_IDENTITIES, matchedAppIds });

		// 前回ログした内容と同一である
		if (SIGNATURE === this.lastDiagnosticSignature) {
			return;
		}

		this.lastDiagnosticSignature = SIGNATURE;
		LOGGER.Info('Running app diagnostic snapshot', {
			// 登録アプリに近いウィンドウ
			windows: WINDOWS,
			// それ以外のウィンドウ
			otherWindowIdentities: OTHER_WINDOW_IDENTITIES,
			// 今回一致した登録アプリ ID
			matchedAppIds
		});
	}

	/**
	 * 変化時だけRendererへ通知する
	 * @param {string[]} nextIds 次のID集合
	 */
	private PublishIfChanged(nextIds: string[]): void {
		// 前回通知した ID と同じである
		if (AreSameAppIds(this.currentAppIds, nextIds)) {
			return;
		}

		this.currentAppIds = [...nextIds].sort();

		// 通知先があり、かつ破棄されていない
		if (this.window && !this.window.isDestroyed()) {
			this.window.webContents.send('running-apps:changed', this.GetCurrentPayload());
		}
	}
}

/** 起動中アプリ監視の唯一のインスタンス */
export const RUNNING_APPS_MONITOR = new RunningAppsMonitor();
