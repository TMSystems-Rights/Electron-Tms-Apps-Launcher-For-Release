/**
 * 登録アプリと起動中プロセスが同じものかを、パスと比較ルールだけで判定する
 * プロセスの列挙は行わず、渡された一覧を読むだけにする
 * @file
 */
import PATH from 'node:path';
import type { TaskbarAppProcess } from './types';

/** 起動中プロセスと突き合わせる、解決済みの登録アプリ */
export interface ResolvedRegisteredApp {
	/** LauncherApp.id */
	id: string;
	/** コンソールタイトルや表示名の比較に使う名前 */
	name: string;
	/** 比較用に正規化する前の実行ファイルパス */
	executablePath: string;
	/** true のとき、WindowsApps のエイリアスはファイル名だけでも一致させてよい */
	allowAliasFileNameFallback: boolean;
	/** Chromium 系のプロファイルディレクトリ。小文字。設定があると実行パスでは一致させない。該当しない起動は未設定 */
	profileDirectory?: string;
	/** プロファイルの表示名。複数プロファイルを区別する */
	profileNames?: string[];
	/** ショートカットから読んだ AppUserModelID。無いときは未設定 */
	appUserModelId?: string;
	/** 一致に使うウィンドウタイトル。指定が無い起動は未設定 */
	windowTitle?: string;
}

/** Windows標準のスクリプト／コンソールホスト */
const SCRIPT_HOST_NAMES = new Set(['cmd.exe', 'conhost.exe', 'cscript.exe', 'mshta.exe', 'powershell.exe', 'pwsh.exe', 'wscript.exe']);

/**
 * Windows実行パスを比較用に正規化する
 * @param {string} value 実行パス
 * @returns {string} 正規化済みパス
 */
export function NormalizePathForMatch(value: string): string {
	// 値が空、または文字列でない
	if (!value || typeof value !== 'string') {
		return '';
	}

	return PATH.win32.normalize(value.trim().replace(/^"|"$/g, '')).toLowerCase();
}

/**
 * App Execution Aliasの登録パスか判定する
 * @param {string} value 登録パス
 * @param {string} localAppData LOCALAPPDATA
 * @returns {boolean} Aliasパスならtrue
 */
export function IsWindowsAppAliasPath(value: string, localAppData: string): boolean {
	// 比較用に正規化した登録パス。空なら Alias ではない
	const NORMALIZED = NormalizePathForMatch(value);
	// WindowsApps 直下。LOCALAPPDATA が空なら空
	const ALIAS_ROOT = NormalizePathForMatch(PATH.win32.join(localAppData, 'Microsoft', 'WindowsApps'));

	return Boolean(ALIAS_ROOT) && (NORMALIZED === ALIAS_ROOT || NORMALIZED.startsWith(`${ALIAS_ROOT}\\`));
}

/**
 * 誤検知を避けるため監視対象外とするホストか判定する
 * @param {string} executablePath 実行パス
 * @returns {boolean} 対象外ならtrue
 */
export function IsExcludedScriptHost(executablePath: string): boolean {
	return SCRIPT_HOST_NAMES.has(PATH.win32.basename(executablePath).toLowerCase());
}

/**
 * Chromium系のプロファイル識別引数を取得する
 * 値だけをクォートした `--profile-directory="Profile 1"` と、引数全体をクォートした `"--profile-directory=Profile 1"` の両方を読む
 * 後者は、Node の spawn が空白を含む引数を渡すときの形
 * @param {string} commandLine 引数またはコマンドライン
 * @returns {string} プロファイルディレクトリ。小文字。指定が無ければ空
 */
export function GetProfileDirectory(commandLine: string): string {
	// 最初に見つかったプロファイル指定。1 番目は引数全体のクォート、2 番目は値のクォート、3 番目はクォートなしの値。指定が無ければ null
	const MATCH = String(commandLine ?? '').match(/"--profile-directory=([^"]+)"|--profile-directory(?:=|\s+)(?:"([^"]+)"|([^\s"]+))/i);

	return (MATCH?.[1] ?? MATCH?.[2] ?? MATCH?.[3] ?? '').trim().toLowerCase();
}

/**
 * AUMIDやウィンドウタイトルを比較用に正規化する
 * @param {string} value 文字列
 * @returns {string} 正規化済み文字列
 */
function NormalizeIdentity(value: string): string {
	return String(value ?? '')
		.normalize('NFKC')
		.trim()
		.toLowerCase();
}

/**
 * batch の簡易コマンドラインを引数配列へ分割する
 * @param {string} value コマンドライン
 * @returns {string[]} 引数
 */
function ParseBatchArguments(value: string): string[] {
	// 分割結果。空入力のときは空配列
	const RESULT: string[] = [];
	// 組み立て中の 1 引数。クォート中は空白も含む
	let current            = '';
	// ダブルクォートの内側なら true。初期は外側
	let inQuotes           = false;
	// 空クォートも含め、出力すべき内容があるか。未着手は false
	let hasContent         = false;

	for (const CH of value.trim()) {
		// クォートの開始または終了である
		if (CH === '"') {
			inQuotes   = !inQuotes;
			hasContent = true;
			continue;
		}

		// クォートの外であり、かつ空白である。どちらか欠けると区切らない
		if (!inQuotes && /\s/.test(CH)) {
			// 空白の前に引数の中身がある
			if (hasContent) {
				RESULT.push(current);
				current    = '';
				hasContent = false;
			}

			continue;
		}

		current   += CH;
		hasContent = true;
	}

	// 末尾に未出力の引数がある
	if (hasContent) {
		RESULT.push(current);
	}

	return RESULT;
}

/**
 * batch 変数を展開する
 * @param {string} value 対象文字列
 * @param {Map<string, string>} variables 変数
 * @returns {string} 展開後文字列
 */
function ExpandBatchVariables(value: string, variables: Map<string, string>): string {
	return value.replace(/%([^%]+)%/g, (token, name: string) => {
		return variables.get(name.toLowerCase()) ?? token;
	});
}

/**
 * batch の start コマンド引数から起動 exe を取り出す
 * @param {string[]} args start 以降の引数
 * @returns {string} exe パス
 */
function GetStartCommandExecutable(args: string[]): string {
	// start のオプションを読み飛ばす位置。先頭は 0
	let index = 0;

	while (args[index]?.startsWith('/')) {
		// 小文字にしたスイッチ。/d のときだけ次も消費する
		const OPTION = args[index].toLowerCase();

		index += 1;

		// 作業ディレクトリ指定であり、かつ次の引数が残っている
		if (OPTION === '/d' && index < args.length) {
			index += 1;
		}
	}

	// start の空タイトルを飛ばす
	if (args[index] === '') {
		index += 1;
	}

	// タイトルの次にある起動対象。無ければ空
	const CANDIDATE = args[index] ?? '';

	// 絶対パスであり、かつ拡張子が exe である
	if (PATH.win32.isAbsolute(CANDIDATE) && PATH.win32.extname(CANDIDATE).toLowerCase() === '.exe') {
		return CANDIDATE;
	}

	return '';
}

/**
 * batch の代表的な `start "" "%VAR%"` 形式から起動 exe を抽出する
 * @param {string} scriptContent batch 内容
 * @returns {string} 起動 exe パス
 */
export function GetBatchLaunchExecutable(scriptContent: string): string {
	// set で集めた変数。キーは小文字。未定義の参照は元のトークンのまま
	const VARIABLES = new Map<string, string>();
	// 改行で分けた行。空スクリプトは空配列
	const LINES     = String(scriptContent ?? '').split(/\r?\n/);

	for (const RAW_LINE of LINES) {
		// 先頭の @ と空白を除いた行。空行は無視する
		const LINE = RAW_LINE.trim().replace(/^@+/, '').trim();

		// 空行、rem、または :: コメントである
		if (!LINE || /^rem(?:\s|$)/i.test(LINE) || LINE.startsWith('::')) {
			continue;
		}

		// set 文の名前と値。マッチしなければ null
		const SET_MATCH = LINE.match(/^set\s+(?:"([^=]+)=(.*)"|([^=\s]+)=(.*))$/i);

		// 変数代入である
		if (SET_MATCH) {
			// 代入先。クォート有無でキャプチャ位置が変わる。空なら捨てる
			const NAME  = (SET_MATCH[1] ?? SET_MATCH[3] ?? '').trim();
			// 代入値。まだ %VAR% を含むことがある
			const VALUE = (SET_MATCH[2] ?? SET_MATCH[4] ?? '').trim();

			// 変数名がある
			if (NAME) {
				VARIABLES.set(NAME.toLowerCase(), ExpandBatchVariables(VALUE, VARIABLES));
			}

			continue;
		}

		// 既知の変数を展開した行
		const EXPANDED = ExpandBatchVariables(LINE, VARIABLES);
		// 展開後の引数。空行なら空配列
		const ARGS     = ParseBatchArguments(EXPANDED);

		// start コマンドでない
		if (ARGS[0]?.toLowerCase() !== 'start') {
			continue;
		}

		// start のうしろから取り出した exe。無ければ空
		const EXECUTABLE_PATH = GetStartCommandExecutable(ARGS.slice(1));

		// exe の絶対パスを取り出せた
		if (EXECUTABLE_PATH) {
			return EXECUTABLE_PATH;
		}
	}

	return '';
}

/**
 * アプリ名と一般的なWindowsタイトル形式を照合する
 * @param {string} expected 登録アプリ名
 * @param {string} actual ウィンドウタイトル
 * @returns {boolean} 一致時true
 */
function MatchesWindowTitle(expected: string, actual: string): boolean {
	// 比較用の登録名。空なら一致させない
	const EXPECTED_VALUE = NormalizeIdentity(expected);
	// 比較用のウィンドウタイトル。空なら一致させない
	const ACTUAL_VALUE   = NormalizeIdentity(actual);

	// 登録名が空、またはタイトルが空である
	if (!EXPECTED_VALUE || !ACTUAL_VALUE) {
		return false;
	}

	return ACTUAL_VALUE === EXPECTED_VALUE || ACTUAL_VALUE.endsWith(` - ${EXPECTED_VALUE}`) || ACTUAL_VALUE.startsWith(`${EXPECTED_VALUE} - `);
}

/**
 * Chromium系ウィンドウタイトルの独立セグメントとプロファイル表示名を照合する
 * @param {ResolvedRegisteredApp} app 登録アプリ
 * @param {TaskbarAppProcess} processInfo タスクバープロセス
 * @returns {boolean} 一致時true
 */
function MatchesProfileWindowTitle(app: ResolvedRegisteredApp, processInfo: TaskbarAppProcess): boolean {
	// プロファイルディレクトリが無い、または表示名が空である
	if (!app.profileDirectory || !app.profileNames?.length) {
		return false;
	}

	// 実行ファイルのパスが違う
	if (NormalizePathForMatch(app.executablePath) !== NormalizePathForMatch(processInfo.executablePath)) {
		return false;
	}

	// ダッシュで分けたタイトル断片。空断片は除く
	const TITLE_SEGMENTS  = NormalizeIdentity(processInfo.windowTitle)
		.split(/\s+[-\u2013\u2014]\s+/u)
		.map((value) => value.trim())
		.filter(Boolean);
	// 比較用のプロファイル表示名。空名は除く
	const PROFILE_NAMES   = new Set(app.profileNames.map(NormalizeIdentity).filter(Boolean));
	// 末尾の一つ前。タイトルが 2 断片未満なら空
	const PROFILE_SEGMENT = TITLE_SEGMENTS.length >= 2 ? TITLE_SEGMENTS[TITLE_SEGMENTS.length - 2] : '';

	return Boolean(PROFILE_SEGMENT) && PROFILE_NAMES.has(PROFILE_SEGMENT);
}

/**
 * 実行パスが一致するか判定する
 * プロファイル指定のある登録は一致させない。Chromium 系は全プロファイルが最初に起動したプロセスで動き、プロセスのコマンドラインからはウィンドウのプロファイルが分からないため
 * @param {ResolvedRegisteredApp} app 登録アプリ
 * @param {TaskbarAppProcess} processInfo タスクバープロセス
 * @returns {boolean} 一致時true。プロファイル指定のある登録は常にfalse
 */
function MatchesExecutable(app: ResolvedRegisteredApp, processInfo: TaskbarAppProcess): boolean {
	// プロファイル指定がある。コマンドラインのプロファイルで判定すると、同じプロセスにある別プロファイルのウィンドウでも一致するため、ウィンドウの AUMID かタイトルに任せる
	if (app.profileDirectory) {
		return false;
	}

	// 比較用のプロセスパス。空なら一致しない
	const PROCESS_PATH = NormalizePathForMatch(processInfo.executablePath);
	// スクリプトホストを除いた登録パス。空なら比較対象が無い
	const APP_PATHS    = [app.executablePath].map(NormalizePathForMatch).filter((value) => value && !IsExcludedScriptHost(value));

	return APP_PATHS.includes(PROCESS_PATH);
}

/**
 * 登録アプリとタスクバープロセスを照合する
 * @param {ResolvedRegisteredApp[]} registeredApps 解決済み登録アプリ
 * @param {TaskbarAppProcess[]} processes タスクバー対象プロセス
 * @returns {string[]} 起動中アプリID
 */
export function MatchRunningAppIds(registeredApps: ResolvedRegisteredApp[], processes: TaskbarAppProcess[]): string[] {
	// 一致した登録アプリ ID。重複は Set が除く
	const RESULT = new Set<string>();

	for (const APP of registeredApps) {
		for (const PROCESS_INFO of processes) {
			// AUMID があり、かつプロセス側と同じである
			if (APP.appUserModelId && NormalizeIdentity(PROCESS_INFO.appUserModelId) === NormalizeIdentity(APP.appUserModelId)) {
				RESULT.add(APP.id);
				break;
			}

			// プロファイル表示名がウィンドウタイトルと一致した
			if (MatchesProfileWindowTitle(APP, PROCESS_INFO)) {
				RESULT.add(APP.id);
				break;
			}

			// タイトル指定があり、実行パスがあるか AUMID が無く、かつタイトルが一致する
			if (APP.windowTitle && (APP.executablePath || !APP.appUserModelId) && MatchesWindowTitle(APP.windowTitle, PROCESS_INFO.windowTitle)) {
				RESULT.add(APP.id);
				break;
			}

			// プロファイル指定が無く、かつ実行パスが一致した
			if (MatchesExecutable(APP, PROCESS_INFO)) {
				RESULT.add(APP.id);
				break;
			}

			// 比較用の登録パス。空ならファイル名比較をしない
			const NORMALIZED = NormalizePathForMatch(APP.executablePath);

			// エイリアスのファイル名比較が許され、プロファイルが無く、かつファイル名が同じである
			if (APP.allowAliasFileNameFallback && !APP.profileDirectory && PATH.win32.basename(NormalizePathForMatch(PROCESS_INFO.executablePath)) === PATH.win32.basename(NORMALIZED)) {
				RESULT.add(APP.id);
				break;
			}
		}
	}

	return [...RESULT].sort();
}

/**
 * ID集合が同一か判定する
 * @param {string[]} left 左辺
 * @param {string[]} right 右辺
 * @returns {boolean} 同一ならtrue
 */
export function AreSameAppIds(left: string[], right: string[]): boolean {
	// 件数が違う
	if (left.length !== right.length) {
		return false;
	}

	// 比較用に並べた左辺
	const SORTED_LEFT  = [...left].sort();
	// 比較用に並べた右辺
	const SORTED_RIGHT = [...right].sort();

	return SORTED_LEFT.every((value, index) => value === SORTED_RIGHT[index]);
}
