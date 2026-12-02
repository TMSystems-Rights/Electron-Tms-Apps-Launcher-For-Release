/**
 * 実行ファイルの存在、アイコン、製品名、ショートカットの解決を Windows 側へ問い合わせる
 * アイコンのディスク保存は icon-cache に渡し、このファイルは抽出結果を返す
 * @file
 */
import FS from 'node:fs';
import PATH from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { app, nativeImage, shell } from 'electron';
import { BuildResolvedIconCacheKey, ReadIconFromDiskCache, WriteIconToDiskCache } from './icon-cache';
import { LOGGER } from './logger';
import type { ProductInfo } from './types';

/** execFile を Promise 化した実行関数 */
const EXEC_FILE_ASYNC = promisify(execFile);

/** ショートカット読込失敗ログの出力モード */
type ShortcutReadFailureLogMode = 'always' | 'once' | 'silent';

/** ショートカット読込失敗を一度だけ出すためのキー集合 */
const LOGGED_SHORTCUT_READ_FAILURES = new Set<string>();

/** PowerShell テキスト出力の UTF-8 前置宣言 */
const POWERSHELL_UTF8_PREFIX = ['[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)', '$OutputEncoding = [System.Text.UTF8Encoding]::new($false)'].join('; ');

/**
 * PowerShell を UTF-8 出力で実行する
 * @param {string} command 実行コマンド
 * @param {number} [timeout=10000] タイムアウト（ms）
 * @returns {Promise<string>} 標準出力
 */
async function RunPowerShellUtf8(command: string, timeout = 10000): Promise<string> {
	// UTF-8 宣言を先頭に付けたコマンド
	const SCRIPT             = `${POWERSHELL_UTF8_PREFIX}; ${command}`;
	// powershell.exe の標準出力。失敗時は reject される
	const { stdout: STDOUT } = await EXEC_FILE_ASYNC('powershell.exe', ['-NoProfile', '-Command', SCRIPT], {
		// コンソールウィンドウを出さない
		windowsHide: true,
		// 待ち時間。単位はミリ秒
		timeout,
		// 標準出力の文字コード
		encoding: 'utf8',
		// 標準出力の上限。単位はバイト
		maxBuffer: 10 * 1024 * 1024
	});

	return STDOUT.trim();
}

/**
 * 製品名として利用可能な文字列か判定する
 * @param {string} value 文字列
 * @returns {boolean} 利用可能なら true
 */
function IsReadableProductText(value: string): boolean {
	// 空、または空白だけである
	if (!value || !value.trim()) {
		return false;
	}

	// 置換不能文字を含み、文字化けしている
	if (value.includes('\uFFFD')) {
		return false;
	}

	return !/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(value);
}

/** 画像ファイルとして直接読み込める拡張子 */
const IMAGE_ICON_EXTENSIONS = new Set(['.ico', '.png', '.webp', '.jpg', '.jpeg']);

/**
 * 画像ファイルパスか判定する
 * @param {string} filePath ファイルパス
 * @returns {boolean} 画像ファイルなら true
 */
function IsImageIconFile(filePath: string): boolean {
	return IMAGE_ICON_EXTENSIONS.has(PATH.extname(filePath).toLowerCase());
}

/** アイコンキャッシュ（path + mtime をキー） */
const ICON_CACHE = new Map<string, string>();

/**
 * 実行パスを正規化する（trim・両端クォート除去・環境変数展開）
 * @param {string} filePath 入力パス
 * @returns {string} 正規化後パス
 */
export function NormalizeExecutablePath(filePath: string): string {
	// 入力が空、または文字列でない
	if (!filePath || typeof filePath !== 'string') {
		return '';
	}

	// 前後空白を除いたパス。このあとクォートと環境変数を外す
	let normalized = filePath.trim();

	// 長さが 2 以上であり、かつ先頭と末尾がダブルクォートである。どれか欠けると外さない
	if (normalized.length >= 2 && normalized.startsWith('"') && normalized.endsWith('"')) {
		normalized = normalized.slice(1, -1).trim();
	}

	// Windows のときだけ %VAR% を環境変数へ展開する
	if (process.platform === 'win32') {
		normalized = normalized.replace(/%([^%]+)%/g, (match, varName: string) => {
			return process.env[varName] ?? match;
		});
	}

	return normalized;
}

/**
 * ファイルの mtime を取得する
 * @param {string} filePath ファイルパス
 * @returns {number} mtime（ミリ秒）
 */
function GetFileMtime(filePath: string): number {
	try {
		return FS.statSync(filePath).mtimeMs;
	} catch {
		return 0;
	}
}

/**
 * 正規化済みパスがディスク上に存在するか判定する
 * @param {string} filePath 正規化済みパス
 * @returns {boolean} 存在すれば true
 */
function RawPathExists(filePath: string): boolean {
	try {
		// Windows の App Execution Alias（Microsoft Store アプリの実行エイリアス）は
		// stat が EACCES になり、fs.existsSync() では存在していても false になる
		// F_OK のアクセス確認なら、通常ファイルと実行エイリアスの両方を判定できる
		FS.accessSync(filePath, FS.constants.F_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * アイコン抽出の 1 回分。method の順に試し、先に取れたものを使う
 */
interface IconRequest {
	/** 抽出対象のファイルパス */
	path: string;
	/** 実行ファイル内のアイコン番号。method が indexed のときだけ使う */
	iconIndex?: number;
	/** associated は関連付け、indexed は番号指定、electron は Electron API、image は画像ファイル */
	method: 'associated' | 'indexed' | 'electron' | 'image';
}

/**
 * アイコン取得リクエスト一覧を構築する
 * @param {string} normalized 正規化済みパス
 * @returns {IconRequest[]} リクエスト一覧（優先順）
 */
function BuildIconRequests(normalized: string): IconRequest[] {
	// ----------------------------------------------
	// ショートカットはリンク先とアイコン指定を優先する
	// ----------------------------------------------
	// 優先順に積む抽出候補。該当が無ければ空
	const REQUESTS: IconRequest[] = [];
	// 対象の拡張子。小文字
	const EXT                     = PATH.extname(normalized).toLowerCase();

	// ショートカットである
	if (EXT === '.lnk') {
		// ショートカット側のアイコンを関連アイコンより先に使うか。未採用は false
		let preferShortcutAssociated = false;

		try {
			// ショートカットの中身。読めなければ catch へ落ちる
			const LINK       = shell.readShortcutLink(normalized);
			// リンク先。未設定は空
			const TARGET     = NormalizeExecutablePath(LINK.target ?? '');
			// 比較用のリンク先。無いときは空
			const TARGET_KEY = TARGET ? PATH.win32.normalize(TARGET).toLowerCase() : '';

			// リンク先と同じ既定アイコン。後回しにしないときは null
			let deferredTargetIcon: IconRequest | null = null;

			// 独自アイコンが指定されている
			if (LINK.icon) {
				// アイコンファイルの正規化パス。空なら未指定
				const ICON_PATH = NormalizeExecutablePath(LINK.icon);

				// アイコンパスがあり、かつディスク上に存在する
				if (ICON_PATH && RawPathExists(ICON_PATH)) {
					// 画像ファイルとして直接読める
					if (IsImageIconFile(ICON_PATH)) {
						REQUESTS.push({ path: ICON_PATH, method: 'image' });
						preferShortcutAssociated = true;
					} else {
						// リソース番号で取るアイコン。番号未指定は 0
						const INDEXED_REQUEST: IconRequest = {
							// アイコンを含むファイル
							path: ICON_PATH,
							// リソース内の番号。未指定は 0
							iconIndex: LINK.iconIndex ?? 0,
							// 番号指定の抽出
							method: 'indexed'
						};

						// 比較用のアイコンパス。小文字
						const ICON_KEY = PATH.win32.normalize(ICON_PATH).toLowerCase();

						// リンク先があり、アイコンが同じファイルであり、かつ番号が 0 である
						if (TARGET_KEY && ICON_KEY === TARGET_KEY && (LINK.iconIndex ?? 0) === 0) {
							deferredTargetIcon = INDEXED_REQUEST;
						} else {
							REQUESTS.push(INDEXED_REQUEST);
							preferShortcutAssociated = true;
						}
					}
				}
			}

			// ショートカット自身の関連アイコンを先に使う
			if (preferShortcutAssociated) {
				REQUESTS.push({ path: normalized, method: 'associated' });
			}

			// リンク先があり、かつディスク上に存在する
			if (TARGET && RawPathExists(TARGET)) {
				REQUESTS.push({ path: TARGET, method: 'electron' });

				// 後回しにしたリンク先アイコンがある
				if (deferredTargetIcon) {
					REQUESTS.push(deferredTargetIcon);
				}

				REQUESTS.push({ path: TARGET, method: 'associated' });
			}
		} catch {
			// ショートカット解決失敗時は .lnk 本体のみ試行
		}

		// ショートカット側のアイコンを優先していない
		if (!preferShortcutAssociated) {
			REQUESTS.push({ path: normalized, method: 'associated' });
		}

		return REQUESTS;
	}

	REQUESTS.push({ path: normalized, method: 'electron' });
	REQUESTS.push({ path: normalized, method: 'associated' });

	return REQUESTS;
}

/**
 * パスが exe または lnk か検証する
 * @param {string} filePath ファイルパス
 * @returns {boolean} 有効なら true
 */
export function IsValidExecutablePath(filePath: string): boolean {
	// 正規化済みパス。空なら判定しない
	const NORMALIZED = NormalizeExecutablePath(filePath);

	// パスが空である
	if (!NORMALIZED) {
		return false;
	}

	// 拡張子。小文字
	const EXT = PATH.extname(NORMALIZED).toLowerCase();
	return EXT === '.exe' || EXT === '.lnk';
}

/**
 * ファイルが存在するか判定する
 * @param {string} filePath ファイルパス
 * @returns {boolean} 存在すれば true
 */
export function PathExists(filePath: string): boolean {
	// 正規化済みパス。空なら存在しないものとして扱う
	const NORMALIZED = NormalizeExecutablePath(filePath);

	// パスが空である
	if (!NORMALIZED) {
		return false;
	}

	return RawPathExists(NORMALIZED);
}

/**
 * 画像ファイルを PowerShell で PNG Base64 として読み込む
 * @param {string} filePath 画像パス
 * @returns {Promise<string | null>} Data URL
 */
async function ExtractImageFileViaPowerShell(filePath: string): Promise<string | null> {
	// 画像ファイルがディスク上に無い
	if (!RawPathExists(filePath)) {
		return null;
	}

	// PowerShell の単一引用符を重ねたパス
	const ESCAPED_PATH = filePath.replace(/'/g, "''");
	// 拡張子。小文字。ico とそれ以外で読み方が違う
	const EXT          = PATH.extname(filePath).toLowerCase();
	// 書き出す一辺。単位は px
	const OUTPUT_SIZE  = 48;

	// System.Drawing で Icon を作る行。拡張子で中身が変わる
	let loadIcon: string;

	// ICO である
	if (EXT === '.ico') {
		loadIcon = `$icon = New-Object System.Drawing.Icon('${ESCAPED_PATH}')`;
	} else {
		loadIcon = `$img = [System.Drawing.Image]::FromFile('${ESCAPED_PATH}'); $icon = [System.Drawing.Icon]::FromHandle(([System.Drawing.Bitmap]$img).GetHicon())`;
	}

	// PNG へ描画する PowerShell。ico とそれ以外で読み込み行が違う
	const SCRIPT = `
# 失敗したら止める。警告で続行しない
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
${loadIcon}
# アイコンを読めなかった。PNG は作らず終了コード 2
if ($null -eq $icon) { exit 2 }
# 書き出す一辺。単位は px
$size = ${OUTPUT_SIZE}
# 透過 PNG の描画先
$bmp = New-Object System.Drawing.Bitmap $size, $size
# 描画コンテキスト。使い終わってもここでは破棄しない
$g = [System.Drawing.Graphics]::FromImage($bmp)
# 縮小しても輪郭が荒れにくい補間
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
# 縁を滑らかにする
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
$g.Clear([System.Drawing.Color]::FromArgb(0, 0, 0, 0))
$g.DrawIcon($icon, (New-Object System.Drawing.Rectangle 0, 0, $size, $size))
# PNG のバイト列を受けるメモリ
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
[Console]::Out.Write([Convert]::ToBase64String($ms.ToArray()))
`;

	try {
		// PowerShell が書いた Base64。失敗や空出力は null
		const STDOUT = await RunPowerShellUtf8(SCRIPT, 15000);

		// Base64 が空である
		if (!STDOUT) {
			return null;
		}

		return `data:image/png;base64,${STDOUT}`;
	} catch (error) {
		LOGGER.Warn('PowerShell image file load failed', {
			// 読めなかった画像
			path: filePath,
			// 失敗理由。Error 以外は文字列化する
			error: error instanceof Error ? error.message : String(error)
		});
		return null;
	}
}

/**
 * 画像ファイル（ico/png 等）を Data URL として取得する
 * @param {string} filePath 画像パス
 * @returns {Promise<string | null>} Data URL
 */
async function TryGetImageFileDataUrl(filePath: string): Promise<string | null> {
	// 画像ファイルがディスク上に無い
	if (!RawPathExists(filePath)) {
		return null;
	}

	// パスと更新時刻からなるキャッシュキー。ファイルが変わると別キー
	const CACHE_KEY = `img:${filePath}:${GetFileMtime(filePath)}`;

	// 同じファイルをすでに変換済みである
	if (ICON_CACHE.has(CACHE_KEY)) {
		return ICON_CACHE.get(CACHE_KEY) ?? null;
	}

	try {
		// パスから読んだ画像。失敗時は空画像
		const IMAGE = nativeImage.createFromPath(filePath);

		// 画素がある
		if (!IMAGE.isEmpty()) {
			// 元の幅と高さ。単位は px
			const SIZE     = IMAGE.getSize();
			// 長辺が 48px を超えるときだけ縮小した画像
			const TARGET   = Math.max(SIZE.width, SIZE.height) > 48 ? IMAGE.resize({ width: 48, height: 48 }) : IMAGE;
			// PNG の Data URL
			const DATA_URL = TARGET.toDataURL();

			ICON_CACHE.set(CACHE_KEY, DATA_URL);
			return DATA_URL;
		}
	} catch (error) {
		LOGGER.Warn('nativeImage load failed', {
			// 読めなかった画像
			path: filePath,
			// 失敗理由。Error 以外は文字列化する
			error: error instanceof Error ? error.message : String(error)
		});
	}

	// Electron で読めないときの PowerShell 結果。失敗時は null
	const FALLBACK = await ExtractImageFileViaPowerShell(filePath);

	// PowerShell が Data URL を返した
	if (FALLBACK) {
		ICON_CACHE.set(CACHE_KEY, FALLBACK);
	}

	return FALLBACK;
}

/**
 * ファイル名（拡張子なし）を取得する
 * @param {string} filePath ファイルパス
 * @returns {string} ファイル名
 */
export function GetBaseNameWithoutExt(filePath: string): string {
	return PATH.basename(filePath, PATH.extname(filePath));
}

/**
 * PowerShell でアイコンを PNG Base64 として抽出する
 * @param {string} filePath ファイルパス
 * @param {number} [iconIndex] リソース内アイコンインデックス（省略時は関連アイコン）
 * @returns {Promise<string | null>} Data URL
 */
async function ExtractIconViaPowerShell(filePath: string, iconIndex?: number): Promise<string | null> {
	// 対象ファイルがディスク上に無い
	if (!RawPathExists(filePath)) {
		return null;
	}

	// 番号指定か関連アイコンか。番号が無いときは assoc
	const CACHE_SCOPE = iconIndex !== undefined ? `idx:${iconIndex}` : 'assoc';
	// 抽出方法、パス、更新時刻からなるキャッシュキー
	const CACHE_KEY   = `ps:${CACHE_SCOPE}:${filePath}:${GetFileMtime(filePath)}`;

	// 同じ条件の抽出結果がメモリにある
	if (ICON_CACHE.has(CACHE_KEY)) {
		return ICON_CACHE.get(CACHE_KEY) ?? null;
	}

	// PowerShell の単一引用符を重ねたパス
	const ESCAPED_PATH        = filePath.replace(/'/g, "''");
	// 書き出す一辺。単位は px
	const OUTPUT_SIZE         = 48;
	// 番号があり、0 以上であり、かつショートカットでない。どれか欠けると関連アイコン
	const USE_EXTRACT_ICON_EX = iconIndex !== undefined && iconIndex >= 0 && PATH.extname(filePath).toLowerCase() !== '.lnk';

	// アイコン取得までの PowerShell。番号指定と関連アイコンで分かれる
	let scriptHead: string;

	// ExtractIconEx で番号指定する
	if (USE_EXTRACT_ICON_EX) {
		scriptHead = `
# 失敗したら止める。警告で続行しない
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class TmsIconExtract {
	[DllImport("shell32.dll", CharSet = CharSet.Unicode)]
	public static extern uint ExtractIconEx(string lpszFile, int nIconIndex, IntPtr[] phiconLarge, IntPtr[] phiconSmall, uint nIcons);
}
'@
# アイコンを取る実行ファイル
$p = '${ESCAPED_PATH}'
# 実行ファイル内のアイコン番号。0 以上
$idx = ${iconIndex}
# 大きいアイコンの受け口。取れなければゼロ
$large = @([IntPtr]::Zero)
# 取れた個数。0 なら失敗
$n = [TmsIconExtract]::ExtractIconEx($p, $idx, $large, $null, 1)
# 個数が 0、またはハンドルがゼロ。どちらかなら PNG は作らず終了コード 2
if ($n -eq 0 -or $large[0] -eq [IntPtr]::Zero) { exit 2 }
# 番号指定で取れたアイコン
$icon = [System.Drawing.Icon]::FromHandle($large[0])
`;
	} else {
		scriptHead = `
# 失敗したら止める。警告で続行しない
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
# 関連付けからアイコンを取るファイル
$p = '${ESCAPED_PATH}'
# 関連付けアイコン。無いときは null
$icon = [System.Drawing.Icon]::ExtractAssociatedIcon($p)
# 関連付けアイコンが無い。PNG は作らず終了コード 2
if ($null -eq $icon) { exit 2 }
`;
	}

	// PNG 化までを行う PowerShell の末尾。先頭の取得方法とは独立
	const SCRIPT_TAIL = `
# 書き出す一辺。単位は px
$size = ${OUTPUT_SIZE}
# 透過 PNG の描画先
$bmp = New-Object System.Drawing.Bitmap $size, $size
# 描画コンテキスト
$g = [System.Drawing.Graphics]::FromImage($bmp)
# 縮小しても輪郭が荒れにくい補間
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
# 縁を滑らかにする
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
$g.Clear([System.Drawing.Color]::FromArgb(0, 0, 0, 0))
$g.DrawIcon($icon, (New-Object System.Drawing.Rectangle 0, 0, $size, $size))
# PNG のバイト列を受けるメモリ
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
[Console]::Out.Write([Convert]::ToBase64String($ms.ToArray()))
`;

	try {
		// PowerShell の標準出力。空なら抽出失敗
		const STDOUT = await RunPowerShellUtf8(scriptHead + SCRIPT_TAIL, 15000);
		// PNG の Base64。前後空白を含む生の出力
		const BASE64 = STDOUT;

		// Base64 が空である
		if (!BASE64) {
			return null;
		}

		// レンダラーへ渡す Data URL
		const DATA_URL = `data:image/png;base64,${BASE64}`;

		ICON_CACHE.set(CACHE_KEY, DATA_URL);
		return DATA_URL;
	} catch (error) {
		LOGGER.Warn('PowerShell icon extraction failed', {
			// 抽出できなかったファイル
			path: filePath,
			// 指定番号。関連アイコンのときは null
			iconIndex: iconIndex ?? null,
			// 失敗理由。Error 以外は文字列化する
			error: error instanceof Error ? error.message : String(error)
		});
		return null;
	}
}

/**
 * Electron API でアイコンを取得する（.lnk には使用しない）
 * @param {string} filePath 正規化済みパス
 * @returns {Promise<string | null>} Data URL
 */
async function TryGetFileIconElectron(filePath: string): Promise<string | null> {
	// 対象ファイルがディスク上に無い
	if (!RawPathExists(filePath)) {
		return null;
	}

	// ショートカットは Electron の getFileIcon を使わない
	if (PATH.extname(filePath).toLowerCase() === '.lnk') {
		return null;
	}

	// 画像ファイルは別経路で読む
	if (IsImageIconFile(filePath)) {
		return null;
	}

	// パスと更新時刻からなるキャッシュキー
	const CACHE_KEY = `electron:${filePath}:${GetFileMtime(filePath)}`;

	// 同じファイルの結果がメモリにある
	if (ICON_CACHE.has(CACHE_KEY)) {
		return ICON_CACHE.get(CACHE_KEY) ?? null;
	}

	try {
		// OS が返す大きいアイコン
		const IMAGE    = await app.getFileIcon(filePath, { size: 'large' });
		// PNG の Data URL
		const DATA_URL = IMAGE.toDataURL();

		ICON_CACHE.set(CACHE_KEY, DATA_URL);
		return DATA_URL;
	} catch (error) {
		LOGGER.Warn('Electron icon extraction failed', {
			// 抽出できなかったファイル
			path: filePath,
			// 失敗理由。Error 以外は文字列化する
			error: error instanceof Error ? error.message : String(error)
		});
		return null;
	}
}

/**
 * アイコンリクエストを処理する
 * @param {IconRequest} request リクエスト
 * @returns {Promise<string | null>} Data URL
 */
async function TryIconRequest(request: IconRequest): Promise<string | null> {
	// 対象ファイルがディスク上に無い
	if (!RawPathExists(request.path)) {
		return null;
	}

	// Electron API で取る
	if (request.method === 'electron') {
		return TryGetFileIconElectron(request.path);
	}

	// 画像ファイルとして読む
	if (request.method === 'image') {
		return TryGetImageFileDataUrl(request.path);
	}

	// 番号が指定されている
	if (request.method === 'indexed' && request.iconIndex !== undefined) {
		return ExtractIconViaPowerShell(request.path, request.iconIndex);
	}

	return ExtractIconViaPowerShell(request.path);
}

/**
 * 解決済みアイコンをメモリ／永続キャッシュへ保存する
 * @param {string} cacheKey キャッシュキー
 * @param {string} dataUrl Data URL
 * @returns {string} Data URL
 */
function RememberResolvedIcon(cacheKey: string, dataUrl: string): string {
	ICON_CACHE.set(cacheKey, dataUrl);
	WriteIconToDiskCache(cacheKey, dataUrl);
	return dataUrl;
}

/**
 * アイコンを Data URL として取得する
 * @param {string} filePath exe/lnk または画像パス
 * @returns {Promise<string | null>} Data URL（失敗時 null）
 */
export async function GetIconDataUrl(filePath: string): Promise<string | null> {
	// ----------------------------------------------
	// メモリとディスクのキャッシュを見る
	// ----------------------------------------------
	// 正規化済みパス。空なら取得しない
	const NORMALIZED = NormalizeExecutablePath(filePath);

	// パスが空である
	if (!NORMALIZED) {
		return null;
	}

	// パスと更新時刻からなる解決済みキャッシュのキー
	const RESOLVED_CACHE_KEY = BuildResolvedIconCacheKey(NORMALIZED, GetFileMtime(NORMALIZED));

	// 同じファイルの Data URL がメモリにある
	if (ICON_CACHE.has(RESOLVED_CACHE_KEY)) {
		return ICON_CACHE.get(RESOLVED_CACHE_KEY) ?? null;
	}

	// ディスクに残っている Data URL。無ければ null
	const CACHED_ON_DISK = ReadIconFromDiskCache(RESOLVED_CACHE_KEY);

	// ディスクキャッシュがヒットした
	if (CACHED_ON_DISK) {
		ICON_CACHE.set(RESOLVED_CACHE_KEY, CACHED_ON_DISK);
		return CACHED_ON_DISK;
	}

	// ----------------------------------------------
	// 画像か、実行ファイルのアイコンを抽出する
	// ----------------------------------------------
	// 画像ファイルである
	if (IsImageIconFile(NORMALIZED)) {
		// 画像から得た Data URL。失敗時は null
		const IMAGE_DATA_URL = await TryGetImageFileDataUrl(NORMALIZED);

		// 画像の Data URL を得られた
		if (IMAGE_DATA_URL) {
			return RememberResolvedIcon(RESOLVED_CACHE_KEY, IMAGE_DATA_URL);
		}
	}

	// 優先順の抽出候補
	const REQUESTS = BuildIconRequests(NORMALIZED);

	for (const REQUEST of REQUESTS) {
		// この候補の Data URL。失敗時は null
		const DATA_URL = await TryIconRequest(REQUEST);

		// 候補から Data URL を得られた
		if (DATA_URL) {
			return RememberResolvedIcon(RESOLVED_CACHE_KEY, DATA_URL);
		}
	}

	return null;
}

/**
 * PowerShell で FileDescription / ProductName を取得する
 * @param {string} filePath exe パス
 * @returns {Promise<ProductInfo>} 製品情報
 */
export async function GetProductInfo(filePath: string): Promise<ProductInfo> {
	// ----------------------------------------------
	// 拡張子に応じて製品情報を取る
	// ----------------------------------------------
	// 正規化済みパス。空なら製品情報を取れない
	const NORMALIZED            = NormalizeExecutablePath(filePath);
	// 取得できないときの空の製品情報
	const FALLBACK: ProductInfo = {
		// ファイル説明。取れないときは空
		fileDescription: '',
		// 製品名。取れないときは空
		productName: ''
	};

	// パスが空、またはディスク上に無い
	if (!NORMALIZED || !RawPathExists(NORMALIZED)) {
		return FALLBACK;
	}

	// 拡張子。小文字
	const EXT = PATH.extname(NORMALIZED).toLowerCase();

	// ショートカットである
	if (EXT === '.lnk') {
		try {
			// ショートカットの中身
			const LINK   = shell.readShortcutLink(NORMALIZED);
			// リンク先。未設定は空
			const TARGET = NormalizeExecutablePath(LINK.target);

			// リンク先があり、存在し、かつ exe である
			if (TARGET && RawPathExists(TARGET) && PATH.extname(TARGET).toLowerCase() === '.exe') {
				return GetProductInfo(TARGET);
			}
		} catch {
			// ショートカット名をフォールバック
		}

		return {
			// ショートカットのファイル名を説明の代わりに使う
			fileDescription: GetBaseNameWithoutExt(NORMALIZED),
			// 製品名は不明
			productName: ''
		};
	}

	// exe 以外である
	if (EXT !== '.exe') {
		return {
			// ファイル名を説明の代わりに使う
			fileDescription: GetBaseNameWithoutExt(NORMALIZED),
			// 製品名は不明
			productName: ''
		};
	}

	// PowerShell の単一引用符を重ねたパス
	const ESCAPED_PATH = NORMALIZED.replace(/'/g, "''");

	try {
		// VersionInfo の JSON。失敗時は catch へ落ちる
		const STDOUT = await RunPowerShellUtf8(`(Get-Item -LiteralPath '${ESCAPED_PATH}').VersionInfo | Select-Object FileDescription,ProductName | ConvertTo-Json -Compress`);

		// 解析した FileDescription と ProductName。欠落時は未設定
		const PARSED = JSON.parse(STDOUT) as {
			FileDescription?: string;
			ProductName?: string;
		};

		return {
			// ファイル説明。空白だけなら空
			fileDescription: (PARSED.FileDescription ?? '').trim(),
			// 製品名。空白だけなら空
			productName: (PARSED.ProductName ?? '').trim()
		};
	} catch (error) {
		LOGGER.Warn('Product info extraction failed', {
			// 読めなかったファイル
			path: filePath,
			// 失敗理由。Error 以外は文字列化する
			error: error instanceof Error ? error.message : String(error)
		});

		return {
			// ファイル名を説明の代わりに使う
			fileDescription: GetBaseNameWithoutExt(NORMALIZED),
			// 製品名は不明
			productName: ''
		};
	}
}

/**
 * アプリ名を自動取得する（優先順位: FileDescription > ProductName > ファイル名）
 * @param {string} filePath exe/lnk パス
 * @returns {Promise<string>} アプリ名
 */
export async function ResolveAppName(filePath: string): Promise<string> {
	// 正規化済みパス。空なら名前を決められない
	const NORMALIZED = NormalizeExecutablePath(filePath);

	// パスが空である
	if (!NORMALIZED) {
		return '';
	}

	// 拡張子。小文字
	const EXT              = PATH.extname(NORMALIZED).toLowerCase();
	// ショートカットの表示名。lnk 以外は空
	const LNK_DISPLAY_NAME = EXT === '.lnk' ? GetBaseNameWithoutExt(NORMALIZED) : '';
	// ファイル説明と製品名。取れない項目は空
	const INFO             = await GetProductInfo(NORMALIZED);

	// ファイル説明が製品名として使える
	if (IsReadableProductText(INFO.fileDescription)) {
		return INFO.fileDescription;
	}

	// 製品名が使える
	if (IsReadableProductText(INFO.productName)) {
		return INFO.productName;
	}

	// ショートカット名がある
	if (LNK_DISPLAY_NAME) {
		return LNK_DISPLAY_NAME;
	}

	return GetBaseNameWithoutExt(NORMALIZED);
}

/**
 * ショートカット情報を読み込む
 * @param {string} lnkPath lnk パス
 * @param {{ failureLogMode?: ShortcutReadFailureLogMode }} [options] ログ出力設定
 * @returns {Promise<{ target: string; args: string; cwd: string; appUserModelId: string } | null>} 解決結果
 */
export async function ReadShortcut(
	lnkPath: string,
	options?: { failureLogMode?: ShortcutReadFailureLogMode }
): Promise<{
	target: string;
	args: string;
	cwd: string;
	appUserModelId: string;
} | null> {
	// 正規化済みの lnk パス。空なら読めない
	const NORMALIZED = NormalizeExecutablePath(lnkPath);

	// パスが空である
	if (!NORMALIZED) {
		return null;
	}

	try {
		// シェルが読んだショートカット
		const LINK = shell.readShortcutLink(NORMALIZED);

		return {
			// リンク先。未設定は空
			target: NormalizeExecutablePath(LINK.target),
			// 引数。未設定は空
			args: LINK.args ?? '',
			// 作業ディレクトリ。未設定は空
			cwd: NormalizeExecutablePath(LINK.cwd ?? ''),
			// AppUserModelID。未設定は空
			appUserModelId: LINK.appUserModelId ?? ''
		};
	} catch (error) {
		// ログへ出す失敗理由。Error 以外は文字列化する
		const MESSAGE          = error instanceof Error ? error.message : String(error);
		// ログの出し方。未指定は毎回
		const FAILURE_LOG_MODE = options?.failureLogMode ?? 'always';
		// 同じ失敗を一度だけにするためのキー
		const LOG_KEY          = `${NORMALIZED.toLowerCase()}\n${MESSAGE}`;
		// always、または once かつ未出力である
		const SHOULD_LOG       = FAILURE_LOG_MODE === 'always' || (FAILURE_LOG_MODE === 'once' && !LOGGED_SHORTCUT_READ_FAILURES.has(LOG_KEY));

		// この失敗をログへ出す
		if (SHOULD_LOG) {
			LOGGED_SHORTCUT_READ_FAILURES.add(LOG_KEY);
			LOGGER.Warn('Shortcut read failed', {
				// 読めなかったショートカット
				path: NORMALIZED,
				// 失敗理由
				error: MESSAGE
			});
		}

		return null;
	}
}
