/**
 * launcher-data.json と app-config.json の読み書き、バックアップ、保存先の移行を行う
 * 画面状態は持たず、正規化済みのデータと成否を返す
 * @file
 */
import FS from 'node:fs';
import PATH from 'node:path';
import { randomUUID } from 'node:crypto';
import type { BrowserWindow } from 'electron';
import { app } from 'electron';
import { LOGGER } from './logger';
import { ResolveDefaultDataDir } from './portable-mode';
import { IsPortableRuntime } from './portable-runtime';
import { ClampWindowSize, GetWindowSizeLimits } from './window';
import type { AppConfig, ConfigInfo, LauncherData, LauncherPane, LauncherSettings, LoadDataResult, MigrateDataDirResult, PaneCount, SaveResult } from './types';

/** 現行スキーマバージョン */
export const CURRENT_SCHEMA_VERSION = 1;

/** バックアップ保持世代数 */
const BACKUP_RETENTION_COUNT = 10;

/**
 * デフォルトの launcher-data を作る
 * @returns {LauncherData} 未分類グループだけを持つ初期データ
 */
export function CreateDefaultLauncherData(): LauncherData {
	// 未分類グループの ID。保存のたびに新規にはしない
	const UNCATEGORIZED_ID = `g-${randomUUID()}`;

	return {
		// この初期データのスキーマ
		schemaVersion: CURRENT_SCHEMA_VERSION,
		// 画面と起動の初期設定
		settings: {
			// 起動時にグループをすべて開く
			toggleInitialState: 'expandAll',
			// 初期ウィンドウサイズ。単位は px
			window: {
				// 初期幅。単位は px
				width: 480,
				// 初期高さ。単位は px
				height: 720
			},
			// OS のアプリモードに追従する
			appearance: 'system',
			// 起動後もランチャーを閉じない
			launchBehavior: 'stay',
			// 終了時のウィンドウサイズを次回に使わない
			rememberWindowSizeOnLaunch: false,
			// 初期ペイン数
			paneCount: 1,
			// 未分類グループを置くペイン
			uncategorizedPane: 'left'
		},
		// 初期グループ。未分類だけ
		groups: [
			{
				// 未分類グループの ID
				id: UNCATEGORIZED_ID,
				// 表示名
				name: '未分類',
				// 並び順。大きいほど後ろ
				order: 9999,
				// 削除できない未分類グループである
				isUncategorized: true
			}
		],
		// 登録アプリ。初期は空
		apps: []
	};
}

/**
 * 設定からペイン数を解決する（dualPaneEnabled からの移行を含む）
 * @param {LauncherSettings} settings 設定
 * @returns {PaneCount} ペイン数
 */
function ResolvePaneCount(settings: LauncherSettings): PaneCount {
	// 1、2、3 のいずれかのペイン数が保存されている
	if (settings.paneCount === 1 || settings.paneCount === 2 || settings.paneCount === 3) {
		return settings.paneCount;
	}

	// 旧形式の 2 ペイン指定が残っている
	if (settings.dualPaneEnabled) {
		return 2;
	}

	return 1;
}

/**
 * 未分類グループの表示ペインを正規化する
 * @param {LauncherPane | undefined} pane ペイン
 * @param {PaneCount} paneCount ペイン数
 * @returns {LauncherPane} 正規化後ペイン
 */
function ResolveUncategorizedPane(pane: LauncherPane | undefined, paneCount: PaneCount): LauncherPane {
	// そのペイン数で選べる位置。3 未満に中央は無い
	const VALID_PANES: LauncherPane[] = paneCount >= 3 ? ['left', 'center', 'right'] : ['left', 'right'];

	// 保存値がそのペイン数で有効である
	if (pane && VALID_PANES.includes(pane)) {
		return pane;
	}

	return 'left';
}

/**
 * グループの所属ペインを正規化する
 * @param {LauncherPane | undefined} pane ペイン
 * @param {PaneCount} paneCount ペイン数
 * @returns {LauncherPane} 正規化後ペイン
 */
function ResolveGroupPane(pane: LauncherPane | undefined, paneCount: PaneCount): LauncherPane {
	// そのペイン数で選べる位置。3 未満に中央は無い
	const VALID_PANES: LauncherPane[] = paneCount >= 3 ? ['left', 'center', 'right'] : ['left', 'right'];

	// 保存値がそのペイン数で有効である
	if (pane && VALID_PANES.includes(pane)) {
		return pane;
	}

	// 中央指定が、中央の無いペイン数に残っている
	if (pane === 'center') {
		return 'left';
	}

	return 'left';
}

/**
 * settings を正規化する（欠落フィールドを補完）
 * @param {LauncherSettings} settings 設定
 * @returns {LauncherSettings} 正規化後設定
 */
function NormalizeSettings(settings: LauncherSettings): LauncherSettings {
	// 欠落フィールドを埋める既定値
	const DEFAULTS   = CreateDefaultLauncherData().settings;
	// 旧形式を含めて決めたペイン数
	const PANE_COUNT = ResolvePaneCount({ ...DEFAULTS, ...settings });

	return {
		...DEFAULTS,
		...settings,
		// 幅と高さ。欠落側は既定値
		window: {
			...DEFAULTS.window,
			...settings.window
		},
		// サイズ記憶の指定。未設定は記憶しない
		rememberWindowSizeOnLaunch: settings.rememberWindowSizeOnLaunch ?? false,
		// 旧形式を含めて決めたペイン数
		paneCount: PANE_COUNT,
		// 未分類グループのペイン。無効値は左
		uncategorizedPane: ResolveUncategorizedPane(settings.uncategorizedPane, PANE_COUNT),
		// グループごとの展開状態。未設定は空
		groupExpandedStates: settings.groupExpandedStates ?? {}
	};
}

/**
 * グループ定義を正規化する
 * @param {LauncherData} data データ
 * @returns {LauncherData} 正規化後データ
 */
function NormalizeLauncherData(data: LauncherData): LauncherData {
	// ----------------------------------------------
	// 設定、展開状態、グループのペインをそろえる
	// ----------------------------------------------
	data.settings = NormalizeSettings(data.settings);

	// 正規化後のペイン数
	const PANE_COUNT = data.settings.paneCount;
	// 残っているグループ ID。展開状態の掃除に使う
	const VALID_IDS  = new Set(data.groups.map((group) => group.id));

	// グループの展開状態が保存されている
	if (data.settings.groupExpandedStates) {
		for (const GROUP_ID of Object.keys(data.settings.groupExpandedStates)) {
			// 対応するグループが消えている
			if (!VALID_IDS.has(GROUP_ID)) {
				delete data.settings.groupExpandedStates[GROUP_ID];
			}
		}
	}

	for (const GROUP of data.groups) {
		// 未分類以外はペイン数に合わせて所属を直す
		if (!GROUP.isUncategorized) {
			GROUP.pane = ResolveGroupPane(GROUP.pane, PANE_COUNT);
		}
	}

	return data;
}

/**
 * app-config.json のパス（固定位置）
 * @returns {string} 絶対パス
 */
export function GetAppConfigPath(): string {
	return PATH.join(app.getPath('userData'), 'app-config.json');
}

/**
 * 既定 dataDir パス
 * @returns {string} 絶対パス
 */
export function GetDefaultDataDir(): string {
	return ResolveDefaultDataDir(app.getPath('userData'), IsPortableRuntime());
}

/**
 * app-config.json を読み込む（存在しなければ作成）
 * @returns {AppConfig} 設定
 */
export function LoadAppConfig(): AppConfig {
	// ポータブル実行では dataDir を userData に固定する
	if (IsPortableRuntime()) {
		return LoadPortableAppConfig();
	}

	// app-config.json の絶対パス
	const CONFIG_PATH = GetAppConfigPath();

	// 設定ファイルがまだ無い
	if (!FS.existsSync(CONFIG_PATH)) {
		// 初回に書く既定の保存先
		const DEFAULT_CONFIG: AppConfig = {
			// 現行スキーマ
			schemaVersion: CURRENT_SCHEMA_VERSION,
			// 既定のデータディレクトリ
			dataDir: GetDefaultDataDir()
		};

		SaveAppConfig(DEFAULT_CONFIG);
		return DEFAULT_CONFIG;
	}

	// ファイルの生テキスト
	const RAW    = FS.readFileSync(CONFIG_PATH, 'utf8');
	// 解析した設定。dataDir が欠けることがある
	const PARSED = JSON.parse(RAW) as AppConfig;

	// 保存先が空である
	if (!PARSED.dataDir) {
		PARSED.dataDir = GetDefaultDataDir();
	}

	return PARSED;
}

/**
 * ポータブル版の app-config を読み込む。dataDir は常に userData へ固定する
 * @returns {AppConfig} 設定
 */
function LoadPortableAppConfig(): AppConfig {
	// ポータブル版で使う dataDir。常に userData
	const PORTABLE_DATA_DIR = GetDefaultDataDir();
	// 書き戻す設定。dataDir は固定
	const CONFIG: AppConfig = {
		// 現行スキーマ
		schemaVersion: CURRENT_SCHEMA_VERSION,
		// ポータブル版のデータディレクトリ
		dataDir: PORTABLE_DATA_DIR
	};
	// app-config.json の絶対パス
	const CONFIG_PATH       = GetAppConfigPath();

	// 設定ファイルがまだ無い
	if (!FS.existsSync(CONFIG_PATH)) {
		SaveAppConfig(CONFIG);
		return CONFIG;
	}

	try {
		// 既存ファイルの設定。壊れていれば catch へ落ちる
		const PARSED = JSON.parse(FS.readFileSync(CONFIG_PATH, 'utf8')) as AppConfig;

		// 保存先があり、かつポータブルの dataDir と違う
		if (PARSED.dataDir && PATH.resolve(PARSED.dataDir) !== PATH.resolve(PORTABLE_DATA_DIR)) {
			LOGGER.Warn('Ignoring non-portable dataDir in portable mode', {
				// 無視した保存先
				ignored: PARSED.dataDir,
				// 実際に使う保存先
				dataDir: PORTABLE_DATA_DIR
			});
			SaveAppConfig(CONFIG);
		}
	} catch (error) {
		LOGGER.Warn('Failed to parse portable app-config.json', {
			// 解析失敗の理由。Error 以外は文字列化する
			error: error instanceof Error ? error.message : String(error)
		});
		SaveAppConfig(CONFIG);
	}

	return CONFIG;
}

/**
 * app-config.json をアトミック保存する
 * @param {AppConfig} config 設定
 */
export function SaveAppConfig(config: AppConfig): void {
	// app-config.json の絶対パス
	const CONFIG_PATH = GetAppConfigPath();
	// 設定ファイルの親ディレクトリ
	const CONFIG_DIR  = PATH.dirname(CONFIG_PATH);

	// 親ディレクトリがまだ無い
	if (!FS.existsSync(CONFIG_DIR)) {
		FS.mkdirSync(CONFIG_DIR, { recursive: true });
	}

	WriteJsonAtomic(CONFIG_PATH, config);
}

/**
 * dataDir 内の launcher-data.json パス
 * @param {string} dataDir データディレクトリ
 * @returns {string} 絶対パス
 */
export function GetLauncherDataPath(dataDir: string): string {
	return PATH.join(dataDir, 'launcher-data.json');
}

/**
 * バックアップディレクトリパス
 * @param {string} dataDir データディレクトリ
 * @returns {string} 絶対パス
 */
function GetBackupDir(dataDir: string): string {
	return PATH.join(dataDir, 'backups');
}

/**
 * JSON をアトミック書き込みする
 * @param {string} filePath 保存先
 * @param {unknown} data 保存データ
 */
function WriteJsonAtomic(filePath: string, data: unknown): void {
	// 保存先の親ディレクトリ
	const DIR       = PATH.dirname(filePath);
	// 置換前に書く一時ファイル。プロセス ID で衝突を避ける
	const TEMP_PATH = `${filePath}.${process.pid}.tmp`;

	// 親ディレクトリがまだ無い
	if (!FS.existsSync(DIR)) {
		FS.mkdirSync(DIR, { recursive: true });
	}

	// 末尾改行付きの JSON
	const CONTENT = `${JSON.stringify(data, null, 2)}\n`;
	// 一時ファイルのファイル記述子
	const FD      = FS.openSync(TEMP_PATH, 'w');

	try {
		FS.writeSync(FD, CONTENT, 0, 'utf8');
		FS.fsyncSync(FD);
	} finally {
		FS.closeSync(FD);
	}

	FS.renameSync(TEMP_PATH, filePath);
}

/**
 * バックアップを作成する
 * @param {string} dataPath launcher-data.json パス
 */
function CreateBackup(dataPath: string): void {
	// まだ保存ファイルが無い
	if (!FS.existsSync(dataPath)) {
		return;
	}

	// launcher-data.json の親ディレクトリ
	const DATA_DIR   = PATH.dirname(dataPath);
	// 世代バックアップのディレクトリ
	const BACKUP_DIR = GetBackupDir(DATA_DIR);

	// バックアップ先がまだ無い
	if (!FS.existsSync(BACKUP_DIR)) {
		FS.mkdirSync(BACKUP_DIR, { recursive: true });
	}

	// ファイル名に使う現在時刻
	const NOW   = new Date();
	// 年月日時分秒。月日と時分秒は 2 桁
	const STAMP = [NOW.getFullYear(), String(NOW.getMonth() + 1).padStart(2, '0'), String(NOW.getDate()).padStart(2, '0')].join('') + '-' + [String(NOW.getHours()).padStart(2, '0'), String(NOW.getMinutes()).padStart(2, '0'), String(NOW.getSeconds()).padStart(2, '0')].join('');

	// 今回のバックアップファイル
	const BACKUP_PATH = PATH.join(BACKUP_DIR, `launcher-data.${STAMP}.json`);
	FS.copyFileSync(dataPath, BACKUP_PATH);
	PurgeOldBackups(BACKUP_DIR);
}

/**
 * 古いバックアップを削除する
 * @param {string} backupDir バックアップディレクトリ
 */
function PurgeOldBackups(backupDir: string): void {
	// 新しい順に並べたバックアップファイル
	const FILES = FS
		.readdirSync(backupDir)
		.filter((f) => f.startsWith('launcher-data.') && f.endsWith('.json'))
		.map((f) => ({
			// ファイル名
			name: f,
			// バックアップの絶対パス
			path: PATH.join(backupDir, f),
			// 更新時刻。単位はミリ秒。新しい順の並べ替えに使う
			mtime: FS.statSync(PATH.join(backupDir, f)).mtimeMs
		}))
		.sort((a, b) => b.mtime - a.mtime);

	for (const FILE of FILES.slice(BACKUP_RETENTION_COUNT)) {
		FS.unlinkSync(FILE.path);
	}
}

/**
 * 最新の有効なバックアップから復旧を試みる
 * @param {string} dataDir データディレクトリ
 * @returns {LauncherData | null} 復旧データ
 */
function RecoverFromBackup(dataDir: string): LauncherData | null {
	// バックアップディレクトリ。無ければ復旧しない
	const BACKUP_DIR = GetBackupDir(dataDir);

	// バックアップが一度も無い
	if (!FS.existsSync(BACKUP_DIR)) {
		return null;
	}

	// 新しい順に並べたバックアップファイル
	const FILES = FS
		.readdirSync(BACKUP_DIR)
		.filter((f) => f.startsWith('launcher-data.') && f.endsWith('.json'))
		.map((f) => ({
			// バックアップの絶対パス
			path: PATH.join(BACKUP_DIR, f),
			// 更新時刻。単位はミリ秒。新しい順の並べ替えに使う
			mtime: FS.statSync(PATH.join(BACKUP_DIR, f)).mtimeMs
		}))
		.sort((a, b) => b.mtime - a.mtime);

	for (const FILE of FILES) {
		try {
			// ファイルの生テキスト
			const RAW  = FS.readFileSync(FILE.path, 'utf8');
			// 解析したランチャーデータ。必須項目が欠けることがある
			const DATA = JSON.parse(RAW) as LauncherData;

			// スキーマ、設定、グループ、アプリが揃っている
			if (DATA.schemaVersion && DATA.settings && Array.isArray(DATA.groups) && Array.isArray(DATA.apps)) {
				LOGGER.Warn('Recovered launcher-data from backup', { backup: FILE.path });
				return DATA;
			}
		} catch {
			// 次のバックアップを試行
		}
	}

	return null;
}

/** インメモリ上の最新データ */
let cachedData: LauncherData | null = null;
/** キャッシュが対応する dataDir。未読込は null */
let cachedDataDir: string | null    = null;

/**
 * launcher-data.json を読み込む
 * @returns {LoadDataResult} 読込結果
 */
export function LoadLauncherData(): LoadDataResult {
	try {
		// ----------------------------------------------
		// 保存先が無ければ初期データを作る
		// ----------------------------------------------
		// 保存先を含む app-config
		const APP_CONFIG = LoadAppConfig();
		// launcher-data.json を置くディレクトリ
		const DATA_DIR   = APP_CONFIG.dataDir;
		// launcher-data.json の絶対パス
		const DATA_PATH  = GetLauncherDataPath(DATA_DIR);

		// データディレクトリがまだ無い
		if (!FS.existsSync(DATA_DIR)) {
			FS.mkdirSync(DATA_DIR, { recursive: true });
		}

		// データファイルがまだ無い
		if (!FS.existsSync(DATA_PATH)) {
			// 空のランチャーデータ
			const DEFAULT_DATA = CreateDefaultLauncherData();
			SaveLauncherData(DEFAULT_DATA);
			cachedData    = DEFAULT_DATA;
			cachedDataDir = DATA_DIR;
			return { success: true, data: DEFAULT_DATA };
		}

		try {
			// ファイルの生テキスト
			const RAW  = FS.readFileSync(DATA_PATH, 'utf8');
			// 解析したランチャーデータ。壊れていれば catch へ落ちる
			const DATA = JSON.parse(RAW) as LauncherData;

			NormalizeLauncherData(DATA);

			cachedData    = DATA;
			cachedDataDir = DATA_DIR;
			return { success: true, data: DATA };
		} catch (parseError) {
			LOGGER.Error('Failed to parse launcher-data.json', {
				// 解析失敗の理由。Error 以外は文字列化する
				error: parseError instanceof Error ? parseError.message : String(parseError)
			});

			// 新しいバックアップから復旧したデータ。無ければ null
			const RECOVERED = RecoverFromBackup(DATA_DIR);

			// 読めるバックアップがあった
			if (RECOVERED) {
				NormalizeLauncherData(RECOVERED);
				SaveLauncherData(RECOVERED);
				cachedData    = RECOVERED;
				cachedDataDir = DATA_DIR;
				return { success: true, data: RECOVERED, recoveredFromBackup: true };
			}

			// バックアップも無いときの初期データ
			const DEFAULT_DATA = CreateDefaultLauncherData();
			SaveLauncherData(DEFAULT_DATA);
			cachedData    = DEFAULT_DATA;
			cachedDataDir = DATA_DIR;
			return {
				// 初期データで読み込み自体は成功
				success: true,
				// 作り直した初期データ
				data: DEFAULT_DATA,
				// 壊れていたため初期化した説明
				error: 'Data file was corrupted. Reset to default.'
			};
		}
	} catch (error) {
		LOGGER.Error('Failed to load launcher data', {
			// 読込失敗の理由。Error 以外は文字列化する
			error: error instanceof Error ? error.message : String(error)
		});

		return {
			// 呼び出し側は失敗として扱う
			success: false,
			// 読込失敗の理由。Error 以外は文字列化する
			error: error instanceof Error ? error.message : String(error)
		};
	}
}

/**
 * launcher-data.json を保存する
 * @param {LauncherData} data 保存データ
 * @returns {SaveResult} 保存結果
 */
export function SaveLauncherData(data: LauncherData): SaveResult {
	try {
		// 保存先を含む app-config
		const APP_CONFIG = LoadAppConfig();
		// launcher-data.json を置くディレクトリ
		const DATA_DIR   = APP_CONFIG.dataDir;
		// launcher-data.json の絶対パス
		const DATA_PATH  = GetLauncherDataPath(DATA_DIR);

		// データディレクトリがまだ無い
		if (!FS.existsSync(DATA_DIR)) {
			FS.mkdirSync(DATA_DIR, { recursive: true });
		}

		CreateBackup(DATA_PATH);
		WriteJsonAtomic(DATA_PATH, data);

		cachedData    = data;
		cachedDataDir = DATA_DIR;

		return { success: true };
	} catch (error) {
		LOGGER.Error('Failed to save launcher data', {
			// 保存失敗の理由。Error 以外は文字列化する
			error: error instanceof Error ? error.message : String(error)
		});

		return {
			// 呼び出し側は失敗として扱う
			success: false,
			// 保存失敗の理由。Error 以外は文字列化する
			error: error instanceof Error ? error.message : String(error)
		};
	}
}

/**
 * キャッシュ済みデータを取得する
 * @returns {LauncherData | null} データ
 */
export function GetCachedData(): LauncherData | null {
	return cachedData;
}

/**
 * 既定 settings を取得する
 * @returns {LauncherSettings} 既定 settings
 */
export function GetDefaultSettings(): LauncherSettings {
	return CreateDefaultLauncherData().settings;
}

/**
 * app-config 参照情報を取得する
 * @returns {{ dataDir: string; defaultDataDir: string }} 設定情報
 */
export function GetConfigInfo(): ConfigInfo {
	// 現在の app-config
	const CONFIG = LoadAppConfig();

	return {
		// 今参照している dataDir
		dataDir: CONFIG.dataDir,
		// インストール形態ごとの既定 dataDir
		defaultDataDir: GetDefaultDataDir(),
		// ポータブル実行なら true
		isPortable: IsPortableRuntime()
	};
}

/**
 * dataDir を移行する
 * @param {string} newDir 新しい dataDir
 * @returns {MigrateDataDirResult} 移行結果
 */
export function MigrateDataDir(newDir: string): MigrateDataDirResult {
	// ----------------------------------------------
	// 移行できる保存先か確かめる
	// ----------------------------------------------
	// ポータブル実行では保存先を固定している
	if (IsPortableRuntime()) {
		return {
			// 移行しない
			success: false,
			// 利用者へ示す拒否理由
			error: 'ポータブル版ではデータ保存先を変更できません。'
		};
	}

	// 絶対パスへ正規化した移行先。空白だけなら空になり得る
	const NORMALIZED = PATH.resolve(newDir.trim());

	// 移行先が空である
	if (!NORMALIZED) {
		return {
			// 移行しない
			success: false,
			// 利用者へ示す入力不足
			error: '保存先フォルダが指定されていません。'
		};
	}

	// 現在の app-config
	const CURRENT_CONFIG = LoadAppConfig();
	// 絶対パスへ正規化した現在の dataDir
	const OLD_DIR        = PATH.resolve(CURRENT_CONFIG.dataDir);

	// 移行先が現在と同じである
	if (NORMALIZED === OLD_DIR) {
		return {
			// コピーは不要で成功
			success: true,
			// そのまま使う dataDir
			dataDir: NORMALIZED
		};
	}

	// app-config を新しい dataDir へ書き終えたか。失敗時の戻しに使う。未書き込みは false
	let configUpdated       = false;
	// 戻し用の元 dataDir。正規化前の保存値
	const PREVIOUS_DATA_DIR = CURRENT_CONFIG.dataDir;

	try {
		// 移行先ディレクトリがまだ無い
		if (!FS.existsSync(NORMALIZED)) {
			FS.mkdirSync(NORMALIZED, { recursive: true });
		}

		// 書き込み可否を確かめる一時ファイル。確認後に消す
		const TEST_FILE = PATH.join(NORMALIZED, `.write-test-${process.pid}`);

		FS.writeFileSync(TEST_FILE, 'ok', 'utf8');
		FS.unlinkSync(TEST_FILE);

		// ----------------------------------------------
		// データとバックアップをコピーする
		// ----------------------------------------------
		// 移行元の launcher-data.json
		const OLD_DATA_PATH  = GetLauncherDataPath(OLD_DIR);
		// 移行先の launcher-data.json
		const NEW_DATA_PATH  = GetLauncherDataPath(NORMALIZED);
		// 移行元のバックアップディレクトリ
		const OLD_BACKUP_DIR = GetBackupDir(OLD_DIR);
		// 移行先のバックアップディレクトリ
		const NEW_BACKUP_DIR = GetBackupDir(NORMALIZED);

		// 移行先に launcher-data.json が既にある
		if (FS.existsSync(NEW_DATA_PATH)) {
			// 既存データがある場合は上書きせず、参照先の切り替えのみ行う
			// 移行先に無く、移行元にはある
		} else if (FS.existsSync(OLD_DATA_PATH)) {
			FS.copyFileSync(OLD_DATA_PATH, NEW_DATA_PATH);
			// ファイルが無く、メモリ上のキャッシュがある
		} else if (cachedData) {
			WriteJsonAtomic(NEW_DATA_PATH, cachedData);
		} else {
			WriteJsonAtomic(NEW_DATA_PATH, CreateDefaultLauncherData());
		}

		// 移行先にバックアップディレクトリが既にある
		if (FS.existsSync(NEW_BACKUP_DIR)) {
			// 既存バックアップがある場合は上書きしない
			// 移行先に無く、移行元にはある
		} else if (FS.existsSync(OLD_BACKUP_DIR)) {
			// コピー先ディレクトリがまだ無い
			if (!FS.existsSync(NEW_BACKUP_DIR)) {
				FS.mkdirSync(NEW_BACKUP_DIR, { recursive: true });
			}

			for (const FILE of FS.readdirSync(OLD_BACKUP_DIR)) {
				// コピー元の絶対パス
				const SOURCE_PATH = PATH.join(OLD_BACKUP_DIR, FILE);

				// ディレクトリではなくファイルである
				if (FS.statSync(SOURCE_PATH).isFile()) {
					FS.copyFileSync(SOURCE_PATH, PATH.join(NEW_BACKUP_DIR, FILE));
				}
			}
		}

		CURRENT_CONFIG.dataDir = NORMALIZED;
		SaveAppConfig(CURRENT_CONFIG);
		configUpdated = true;

		cachedDataDir = NORMALIZED;

		// 移行後に読み直したデータ。失敗時は data が無い
		const LOAD_RESULT = LoadLauncherData();

		// 読み直したデータがある
		if (LOAD_RESULT.data) {
			cachedData = LOAD_RESULT.data;
		}

		LOGGER.Info('Migrated dataDir', { from: OLD_DIR, to: NORMALIZED });

		return {
			// 参照先の切り替えまで成功
			success: true,
			// 新しい dataDir
			dataDir: NORMALIZED
		};
	} catch (error) {
		// app-config を書き換えたあとで失敗した
		if (configUpdated) {
			try {
				CURRENT_CONFIG.dataDir = PREVIOUS_DATA_DIR;
				SaveAppConfig(CURRENT_CONFIG);
				cachedDataDir = PREVIOUS_DATA_DIR;
			} catch (rollbackError) {
				LOGGER.Error('Failed to rollback dataDir config', {
					// 設定を戻せなかった理由。Error 以外は文字列化する
					error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
				});
			}
		}

		// ログと戻り値に載せる失敗理由。Error 以外は文字列化する
		const MESSAGE = error instanceof Error ? error.message : String(error);

		LOGGER.Error('Failed to migrate dataDir', {
			// 移行失敗の理由
			error: MESSAGE,
			// 指定された移行先
			newDir: NORMALIZED
		});

		return {
			// 呼び出し側は失敗として扱う
			success: false,
			// 移行失敗の理由
			error: MESSAGE
		};
	}
}

/**
 * キャッシュ済み dataDir を取得する
 * @returns {string | null} dataDir
 */
export function GetCachedDataDir(): string | null {
	return cachedDataDir;
}

/**
 * 終了時に現在のウィンドウサイズを保存する
 * @param {BrowserWindow} win ウィンドウ
 */
export function PersistCurrentWindowSize(win: BrowserWindow): void {
	// キャッシュ済みデータ。未読込、またはサイズ記憶がオフなら保存しない
	const DATA = GetCachedData();

	// サイズを覚えない設定である
	if (!DATA?.settings.rememberWindowSizeOnLaunch) {
		return;
	}

	// 保存済みペイン数。未設定は 1
	const PANE_COUNT              = DATA?.settings.paneCount ?? 1;
	// 作業領域に収まる幅と高さの範囲。単位は px
	const LIMITS                  = GetWindowSizeLimits(win, PANE_COUNT);
	// 終了時点の幅と高さ。単位は px
	const [RAW_WIDTH, RAW_HEIGHT] = win.getSize();
	// 下限と上限へ丸めたサイズ。単位は px
	const SIZE                    = ClampWindowSize(RAW_WIDTH, RAW_HEIGHT, LIMITS);

	// 幅も高さも保存済みと同じである
	if (DATA.settings.window.width === SIZE.width && DATA.settings.window.height === SIZE.height) {
		return;
	}

	DATA.settings.window.width  = SIZE.width;
	DATA.settings.window.height = SIZE.height;
	SaveLauncherData(DATA);
}
