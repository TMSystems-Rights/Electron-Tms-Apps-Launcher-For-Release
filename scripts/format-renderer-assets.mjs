/**
 * src/renderer 配下の HTML と CSS の体裁を揃える
 * 対象ファイルは上書きする。対象外の拡張子は読まない。削除はしない
 * 終了コード 0 は成功、1 は --check で差分があったこと
 * @file
 */
import FS from 'node:fs/promises';
import PATH from 'node:path';
import PROCESS from 'node:process';
import PRETTIER from 'prettier';
import CSS_LANGUAGE_SERVICE from 'vscode-css-languageservice';

/** CSS 言語サービスと、編集を文書へ適用する型。HTML の整形には使わない */
const { getCSSLanguageService: GET_CSS_LANGUAGE_SERVICE, TextDocument: TEXT_DOCUMENT } = CSS_LANGUAGE_SERVICE;

/** リポジトリのルート。このスクリプトの親ディレクトリ */
const ROOT_DIR             = PATH.resolve(import.meta.dirname, '..');
/** 整形する HTML と CSS のルート。この配下以外は読まない */
const TARGET_DIR           = PATH.join(ROOT_DIR, 'src', 'renderer');
/** --check のときは書き込まない。差分があれば終了コード 1。無いときは上書きする */
const CHECK_MODE           = PROCESS.argv.includes('--check');
/** VS Code 標準 CSS formatter と同じ言語サービス */
const CSS_SERVICE          = GET_CSS_LANGUAGE_SERVICE();
/** HTML 用の Prettier 設定ファイル。CSS には使わない */
const PRETTIER_CONFIG_PATH = PATH.join(ROOT_DIR, '.prettierrc.json');

/**
 * 対象ファイルを再帰的に取得する
 * @param {string} dir ディレクトリ
 * @returns {Promise<string[]>} 対象ファイル
 */
async function CollectTargetFiles(dir) {
	// 直下のファイルと子ディレクトリ。再帰で HTML と CSS だけ集める
	const ENTRIES     = await FS.readdir(dir, {
		// 名前だけでなくファイルかディレクトリかの区別も取る
		withFileTypes: true
	});
	// 集めた絶対パス。まだ無ければ空配列
	const FOUND_FILES = [];

	// 走査中の項目。ファイルとディレクトリの両方を含む
	for (const ENTRY of ENTRIES) {
		// 項目の絶対パス。再帰と収集の両方で使う
		const FULL_PATH = PATH.join(dir, ENTRY.name);

		// ディレクトリなら中を再帰して結果へ足す。ファイル判定には進まない
		if (ENTRY.isDirectory()) {
			FOUND_FILES.push(...(await CollectTargetFiles(FULL_PATH)));
			continue;
		}

		// ファイルであり、拡張子が html か css のときだけ対象にする。どちらか欠けると捨てる
		if (ENTRY.isFile() && ['.html', '.css'].includes(PATH.extname(ENTRY.name).toLowerCase())) {
			FOUND_FILES.push(FULL_PATH);
		}
	}

	return FOUND_FILES;
}

/**
 * HTML をユーザー設定相当の Prettier 設定で整形する
 * @param {string} filePath ファイルパス
 * @param {string} source 元テキスト
 * @returns {Promise<string>} 整形後テキスト
 */
async function FormatHtml(filePath, source) {
	// 解決した Prettier 設定。設定ファイルが読めないときは null で、既定の整形になる
	const OPTIONS = await PRETTIER.resolveConfig(filePath, {
		// 使う Prettier 設定ファイル。見つからないときは null になる
		config: PRETTIER_CONFIG_PATH
	});

	return PRETTIER.format(source, {
		// 解決した設定。null のときは Prettier の既定だけが残る
		...OPTIONS,
		// パーサ選択に使うパス。拡張子の解釈は parser で上書きする
		filepath: filePath,
		// HTML として整形する
		parser: 'html'
	});
}

/**
 * CSS を VS Code 標準 CSS formatter 相当に整形する
 * @param {string} filePath ファイルパス
 * @param {string} source 元テキスト
 * @returns {string} 整形後テキスト。改行は CRLF
 */
function FormatCss(filePath, source) {
	// 整形対象の CSS 文書。バージョン 0 は未編集の初期テキスト
	const DOCUMENT = TEXT_DOCUMENT.create(`file:///${filePath.replace(/\\/g, '/')}`, 'css', 0, source);
	// 適用する編集。差分が無いときは空配列
	const EDITS    = CSS_SERVICE.format(DOCUMENT, undefined, {
		// インデント幅。スペースにはしない
		tabSize: 4,
		// タブでインデントする
		insertSpaces: false
	});

	// 整形した CSS。言語サービスは改行を LF で返す
	const FORMATTED = TEXT_DOCUMENT.applyEdits(DOCUMENT, EDITS);

	// 作業ツリーの改行（.gitattributes の eol=crlf）と、HTML の Prettier（endOfLine: crlf）に合わせ、改行を CRLF にそろえる
	return FORMATTED.replace(/\r?\n/g, '\r\n');
}

/**
 * ファイルを整形する
 * @param {string} filePath ファイルパス
 * @returns {Promise<boolean>} 変更が必要なら true
 */
async function FormatFile(filePath) {
	// 元テキスト。整形結果との比較に使う
	const SOURCE    = await FS.readFile(filePath, 'utf8');
	// 小文字の拡張子。html 以外はこの関数では CSS として整形する
	const EXT       = PATH.extname(filePath).toLowerCase();
	// 整形後テキスト。元と同じなら書き込み不要
	const FORMATTED = EXT === '.html' ? await FormatHtml(filePath, SOURCE) : FormatCss(filePath, SOURCE);

	// 内容が同じなら変更無し
	if (FORMATTED === SOURCE) {
		return false;
	}

	// check でないときだけ上書きする。check は差分の有無だけ返す
	if (!CHECK_MODE) {
		await FS.writeFile(filePath, FORMATTED, 'utf8');
	}

	return true;
}

/** 整形対象の絶対パス。HTML と CSS 以外は含まない */
const FILES         = await CollectTargetFiles(TARGET_DIR);
/** 内容が変わった相対パス。空なら差分なし */
const CHANGED_FILES = [];

// 対象の絶対パス。ログ用の相対パスはルートから切る
for (const FILE_PATH of FILES) {
	// 整形差分があるファイルだけ一覧に残す
	if (await FormatFile(FILE_PATH)) {
		CHANGED_FILES.push(PATH.relative(ROOT_DIR, FILE_PATH));
	}
}

// 一つでも差分があるときだけログを出し、check なら終了コード 1 にする
if (CHANGED_FILES.length > 0) {
	// check は未整形、通常実行は書き込み済み、の表示文言
	const ACTION = CHECK_MODE ? 'needs formatting' : 'formatted';

	// 差分があった相対パス
	for (const FILE_PATH of CHANGED_FILES) {
		console.log(`${ACTION}: ${FILE_PATH}`);
	}

	// check で差分があるときは失敗。書き込みモードでは終了コードを変えない
	if (CHECK_MODE) {
		PROCESS.exitCode = 1;
	}
} else {
	console.log('renderer HTML/CSS formatting is up to date');
}
