/**
 * 登録アプリを、拡張子と管理者権限に応じた方法で起動する
 * 起動結果以外は保存せず、データ更新は呼び出し側が行う
 * @file
 */
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import PATH from 'node:path';
import { app, dialog, shell } from 'electron';
import type { BrowserWindow } from 'electron';
import { LOGGER } from './logger';
import { IsValidExecutablePath, NormalizeExecutablePath, PathExists, ReadShortcut } from './native';
import { GetOutlookClassicLaunchAction, IsOutlookClassicExecutable, RunOutlookClassicGuard } from './outlook-classic';
import type { OutlookClassicGuardResult } from './outlook-classic';
import type { LaunchResult } from './types';

/** execFile / spawn 単体では直接起動できない拡張子 */
const SCRIPT_EXTENSIONS = new Set(['.bat', '.cmd', '.ps1', '.vbs', '.js']);

/** コンソール（黒い画面）を伴うインタプリタの実行ファイル名 */
const CONSOLE_INTERPRETERS = new Set(['cmd.exe', 'powershell.exe', 'pwsh.exe', 'wscript.exe', 'cscript.exe']);

/** Edge はプロファイル起動を自前の broker が処理するため、v1.7.1 と同じ direct 起動にする */
const DIRECT_GUI_EXECUTABLES = new Set(['msedge.exe', 'msedge_proxy.exe']);

/** 実際の起動・処理方式 */
type LaunchVia = 'runas' | 'direct' | 'shellexecute' | 'shortcut-runas' | 'foreground';

/** Outlook classic 起動前ガードの結果 */
type OutlookClassicPrelaunchResult = { action: 'continue' } | { action: 'activated'; guardResult: OutlookClassicGuardResult } | { action: 'cancelled'; guardResult: OutlookClassicGuardResult };

/**
 * ショートカット起動用 VBS スクリプトのパス
 * @returns {string} VBS パス
 */
function GetLaunchShortcutScriptPath(): string {
	// パッケージ済みなら resources、開発時はアプリ直下
	if (app.isPackaged) {
		return PATH.join(process.resourcesPath, 'launch-shortcut.vbs');
	}

	return PATH.join(app.getAppPath(), 'resources', 'launch-shortcut.vbs');
}

/**
 * GUI 実行ファイル起動用 VBS スクリプトのパス
 * @returns {string} VBS パス
 */
function GetLaunchExeScriptPath(): string {
	// パッケージ済みなら resources、開発時はアプリ直下
	if (app.isPackaged) {
		return PATH.join(process.resourcesPath, 'launch-exe.vbs');
	}

	return PATH.join(app.getAppPath(), 'resources', 'launch-exe.vbs');
}

/**
 * Outlook classic guard 用 PowerShell スクリプトのパス
 * @returns {string} PowerShell パス
 */
function GetOutlookClassicGuardScriptPath(): string {
	// パッケージ済みなら resources、開発時はアプリ直下
	if (app.isPackaged) {
		return PATH.join(process.resourcesPath, 'outlook-classic-guard.ps1');
	}

	return PATH.join(app.getAppPath(), 'resources', 'outlook-classic-guard.ps1');
}

/**
 * 起動後のランチャー挙動を適用する
 * @param {BrowserWindow} win メインウィンドウ
 * @param {'stay' | 'minimize' | 'close'} behavior 挙動
 */
function ApplyLaunchBehavior(win: BrowserWindow, behavior: 'stay' | 'minimize' | 'close'): void {
	// 起動後にランチャーを最小化する
	if (behavior === 'minimize') {
		win.minimize();
		return;
	}

	// 起動後にランチャーを閉じる
	if (behavior === 'close') {
		win.close();
	}
}

/**
 * ランチャーとは別プロセスとして起動する（ランチャー終了時に連鎖終了しない）
 * @param {string} command 実行ファイル
 * @param {string[]} argList 引数
 * @param {string} [cwd] 作業ディレクトリ
 * @param {boolean} [windowsHide=false] ウィンドウ非表示
 * @param {boolean} [verbatim=false] 引数を引用符で包み直さず、そのまま渡す（windowsVerbatimArguments）
 * @returns {Promise<void>}
 */
function SpawnDetached(command: string, argList: string[], cwd?: string, windowsHide = false, verbatim = false): Promise<void> {
	return new Promise((resolve, reject) => {
		// 親終了の影響を受けない子プロセス
		const CHILD = spawn(command, argList, {
			// 作業ディレクトリ。空なら親のカレントを使う
			cwd: cwd || undefined,
			// 親の終了で子を巻き込まない
			detached: true,
			// 標準入出力を親に繋がない
			stdio: 'ignore',
			// true のとき子ウィンドウを出さない
			windowsHide,
			// true のとき引数を Node が再クォートしない
			windowsVerbatimArguments: verbatim
		});

		CHILD.once('error', reject);
		CHILD.unref();
		resolve();
	});
}

/**
 * 短時間で終了するヘルパープロセスを起動し、終了コードと出力を確認する
 * @param {string} command 実行ファイル
 * @param {string[]} argList 引数
 * @param {string} [cwd] 作業ディレクトリ
 * @param {boolean} [windowsHide=false] ウィンドウ非表示
 * @returns {Promise<void>}
 */
function SpawnAndWait(command: string, argList: string[], cwd?: string, windowsHide = false): Promise<void> {
	return new Promise((resolve, reject) => {
		// 標準出力の断片。終了時に結合する
		const STDOUT_CHUNKS: string[] = [];
		// 標準エラーの断片。終了時に結合する
		const STDERR_CHUNKS: string[] = [];
		// 終了コードを待つ子プロセス
		const CHILD                   = spawn(command, argList, {
			// 作業ディレクトリ。空なら親のカレントを使う
			cwd: cwd || undefined,
			// 入力は捨て、出力だけ受け取る
			stdio: ['ignore', 'pipe', 'pipe'],
			// true のとき子ウィンドウを出さない
			windowsHide
		});

		CHILD.stdout.setEncoding('utf8');
		CHILD.stderr.setEncoding('utf8');

		CHILD.stdout.on('data', (chunk: string) => {
			STDOUT_CHUNKS.push(chunk);
		});

		CHILD.stderr.on('data', (chunk: string) => {
			STDERR_CHUNKS.push(chunk);
		});

		CHILD.once('error', reject);
		CHILD.once('close', (code) => {
			// 標準出力。前後空白は除く。無ければ空
			const STDOUT_TEXT = STDOUT_CHUNKS.join('').trim();
			// 標準エラー。前後空白は除く。無ければ空
			const STDERR_TEXT = STDERR_CHUNKS.join('').trim();
			// 失敗メッセージに載せる本文。標準エラーが空なら標準出力
			const DETAIL      = STDERR_TEXT || STDOUT_TEXT;

			// 終了コード 0 は成功
			if (code === 0) {
				resolve();
				return;
			}

			reject(new Error(`${command} exited with code ${code ?? 'unknown'}${DETAIL ? `: ${DETAIL}` : ''}`));
		});
	});
}

/**
 * PowerShell -EncodedCommand 用に UTF-16LE Base64 化する
 * @param {string} script PowerShell スクリプト
 * @returns {string} Base64 文字列
 */
function EncodePowerShellCommand(script: string): string {
	return Buffer.from(script, 'utf16le').toString('base64');
}

/**
 * Windows コマンドライン引数として安全にダブルクォートする
 * @param {string} value 引数値
 * @returns {string} クォート済み引数
 */
function QuoteWindowsArgument(value: string): string {
	// 空の引数は空のクォートにする
	if (!value) {
		return '""';
	}

	return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1')}"`;
}

/**
 * 管理者権限で Start-Process するための PowerShell を起動する
 * @param {string} filePath 起動対象
 * @param {string} argumentLine 引数文字列
 * @param {string} workingDir 作業ディレクトリ
 * @returns {Promise<void>}
 */
async function StartProcessElevated(filePath: string, argumentLine: string, workingDir: string): Promise<void> {
	// Start-Process へ渡す JSON を UTF-8 Base64 にしたもの
	const PAYLOAD = Buffer.from(
		JSON.stringify({
			// 昇格して起動する実行ファイル
			filePath: filePath,
			// 引数文字列。空なら引数なし
			argumentLine: argumentLine,
			// 作業ディレクトリ。空なら指定しない
			workingDir: workingDir
		}),
		'utf8'
	).toString('base64');
	// EncodedCommand に載せる PowerShell。payload を展開して RunAs する
	const SCRIPT  = `
# 失敗したら止める。警告で続行しない
$ErrorActionPreference = 'Stop'
# コンソール出力を BOM なし UTF-8 にする
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
# パイプライン出力のエンコード。コンソール出力と揃える
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
# Base64 から戻した起動パラメータ。filePath、argumentLine、workingDir を持つ
$payload = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${PAYLOAD}')) | ConvertFrom-Json
# Start-Process の引数。FilePath と Verb は必須
$params = @{
	# 昇格して起動する実行ファイル
	FilePath = [string]$payload.filePath
	# 管理者として起動する
	Verb = 'RunAs'
}
# 引数文字列。空白だけなら引数を付けない
$argumentLine = [string]$payload.argumentLine
# 引数があるときだけ ArgumentList を付ける。空なら付けない
if (-not [string]::IsNullOrWhiteSpace($argumentLine)) {
	$params.ArgumentList = $argumentLine
}
# 作業ディレクトリ。空白だけなら付けない
$workingDir = [string]$payload.workingDir
# 作業ディレクトリがあるときだけ付ける。空なら付けない
if (-not [string]::IsNullOrWhiteSpace($workingDir)) {
	$params.WorkingDirectory = $workingDir
}
Start-Process @params
`;

	await SpawnAndWait('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', EncodePowerShellCommand(SCRIPT)], undefined, true);
}

/**
 * Windows のコマンドライン引数文字列を引数配列へ分割する
 * ダブルクォートで囲まれた区間は 1 引数として扱い、囲みクォートは除去する
 * 例: '/c "C:\\my path\\x.bat"' -> ['/c', 'C:\\my path\\x.bat']
 * @param {string} argString 引数文字列
 * @returns {string[]} 引数配列
 */
function ParseWindowsArgs(argString: string): string[] {
	// 分割結果。空入力のときは空配列のまま返す
	const RESULT: string[] = [];
	// 前後空白を除いた入力。空なら引数なし
	const TRIMMED          = argString.trim();

	// 引数文字列が空である
	if (!TRIMMED) {
		return RESULT;
	}

	// 組み立て中の 1 引数。クォート中は空白も含む
	let current    = '';
	// ダブルクォートの内側なら true。初期は外側
	let inQuotes   = false;
	// 空クォートも含め、出力すべき内容があるか。未着手は false
	let hasContent = false;

	for (const CH of TRIMMED) {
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
 * ターゲットがコンソール（黒い画面）を伴うインタプリタ／スクリプトか判定する
 * @param {string} targetPath 実行パス
 * @returns {boolean} コンソール系なら true
 */
function IsConsoleScriptTarget(targetPath: string): boolean {
	// 比較用のファイル名。小文字
	const BASE = PATH.basename(targetPath).toLowerCase();

	// コンソールを出すインタプリタ本体である
	if (CONSOLE_INTERPRETERS.has(BASE)) {
		return true;
	}

	return SCRIPT_EXTENSIONS.has(PATH.extname(targetPath).toLowerCase());
}

/**
 * ShellExecute ヘルパーではなく direct 起動を使う GUI 実行ファイルか判定する
 * @param {string} targetPath 実行パス
 * @returns {boolean} direct 起動対象なら true
 */
function ShouldLaunchGuiDirectly(targetPath: string): boolean {
	return DIRECT_GUI_EXECUTABLES.has(PATH.basename(targetPath).toLowerCase());
}

/**
 * Outlook classic の残留プロセス終了確認を表示する
 * @param {BrowserWindow} win メインウィンドウ
 * @param {OutlookClassicGuardResult} guardResult guard 結果
 * @returns {Promise<boolean>} 再起動を続行するなら true
 */
async function ConfirmTerminateOutlookClassic(win: BrowserWindow, guardResult: OutlookClassicGuardResult): Promise<boolean> {
	// 表示用の PID 列。プロセスが無ければ空
	const PROCESS_IDS = guardResult.processIds.join(', ');
	// ダイアログの選択。0 が再起動、1 がキャンセル
	const RESULT      = await dialog.showMessageBox(win, {
		// 警告アイコン
		type: 'warning',
		// 左が再起動、右がキャンセル
		buttons: ['終了して再起動', 'キャンセル'],
		// Enter の初期位置はキャンセル
		defaultId: 1,
		// Esc もキャンセル
		cancelId: 1,
		// ボタンをリンク表示にしない
		noLink: true,
		// ダイアログタイトル
		title: 'Outlook の残留プロセス',
		// 本文
		message: 'Outlook のプロセスは残っていますが、表示中のウィンドウが見つかりません。',
		// 注意と、PID があるときだけ付ける行
		detail: ['未保存のメールや同期処理がある場合はキャンセルしてください。', `残留プロセスを終了して Outlook を再起動しますか？${PROCESS_IDS ? `\nPID: ${PROCESS_IDS}` : ''}`].join('\n')
	});

	return RESULT.response === 0;
}

/**
 * Outlook classic の可視ウィンドウを前面化する
 * @param {string} scriptPath guard スクリプト
 * @param {string} sourcePath ランチャー登録パス
 * @param {string} targetPath 起動対象パス
 * @returns {Promise<OutlookClassicPrelaunchResult>} 起動前処理結果
 */
async function ActivateOutlookClassicWindow(scriptPath: string, sourcePath: string, targetPath: string): Promise<OutlookClassicPrelaunchResult> {
	// 前面化の成否。ウィンドウが消えていれば windows は空
	const GUARD_RESULT = await RunOutlookClassicGuard(scriptPath, 'activate');

	// 前面化するウィンドウが残っていない
	if (GUARD_RESULT.windows.length === 0) {
		LOGGER.Warn('Outlook classic window disappeared before activation', {
			// ランチャーに登録されたパス
			path: sourcePath,
			// 解決した起動対象
			target: targetPath,
			// 検査時点の PID。無ければ空
			processIds: GUARD_RESULT.processIds
		});
		return { action: 'continue' };
	}

	LOGGER.Info('Outlook classic window activation requested', {
		// ランチャーに登録されたパス
		path: sourcePath,
		// 解決した起動対象
		target: targetPath,
		// 前面化できた件数
		activated: GUARD_RESULT.activated,
		// 前面化したウィンドウ。無ければ未設定
		window: GUARD_RESULT.activatedWindow
	});

	return { action: 'activated', guardResult: GUARD_RESULT };
}

/**
 * Outlook classic の残留プロセスを終了する
 * @param {string} scriptPath guard スクリプト
 * @param {string} sourcePath ランチャー登録パス
 * @param {string} targetPath 起動対象パス
 * @returns {Promise<OutlookClassicPrelaunchResult>} 起動前処理結果
 */
async function TerminateOutlookClassicResidualProcess(scriptPath: string, sourcePath: string, targetPath: string): Promise<OutlookClassicPrelaunchResult> {
	// 終了処理の結果。途中でウィンドウが出たら前面化へ切り替える
	const GUARD_RESULT = await RunOutlookClassicGuard(scriptPath, 'terminate');

	// 終了前に可視ウィンドウが現れた
	if (GUARD_RESULT.windows.length > 0) {
		LOGGER.Info('Outlook classic window appeared before termination', {
			// ランチャーに登録されたパス
			path: sourcePath,
			// 解決した起動対象
			target: targetPath,
			// 残っている PID
			processIds: GUARD_RESULT.processIds
		});
		return ActivateOutlookClassicWindow(scriptPath, sourcePath, targetPath);
	}

	// 終了エラーがある、またはプロセスが残っている。どちらかで失敗とする
	if (GUARD_RESULT.errors.length > 0 || GUARD_RESULT.remainingProcessIds.length > 0) {
		throw new Error(['Outlook の残留プロセスを終了できませんでした。', GUARD_RESULT.remainingProcessIds.length > 0 ? `残存 PID: ${GUARD_RESULT.remainingProcessIds.join(', ')}` : '', GUARD_RESULT.errors.join('\n')].filter(Boolean).join('\n'));
	}

	LOGGER.Info('Outlook classic residual process terminated', {
		// ランチャーに登録されたパス
		path: sourcePath,
		// 解決した起動対象
		target: targetPath,
		// 終了できた PID
		terminatedProcessIds: GUARD_RESULT.terminatedProcessIds
	});

	return { action: 'continue' };
}

/**
 * Outlook classic 起動前に、既存ウィンドウ前面化または残留プロセス確認を行う
 * @param {BrowserWindow} win メインウィンドウ
 * @param {string} sourcePath ランチャー登録パス
 * @param {string} targetPath 起動対象パス
 * @returns {Promise<OutlookClassicPrelaunchResult>} 起動前処理結果
 */
async function HandleOutlookClassicBeforeLaunch(win: BrowserWindow, sourcePath: string, targetPath: string): Promise<OutlookClassicPrelaunchResult> {
	// ----------------------------------------------
	// Outlook classic 以外は起動を続ける
	// ----------------------------------------------
	// Windows 以外、または Outlook classic の実行ファイルでない
	if (process.platform !== 'win32' || !IsOutlookClassicExecutable(targetPath)) {
		return { action: 'continue' };
	}

	// guard スクリプトの絶対パス
	const SCRIPT_PATH = GetOutlookClassicGuardScriptPath();

	// スクリプトが配置されていない
	if (!PathExists(SCRIPT_PATH)) {
		LOGGER.Warn('Outlook classic guard script not found', {
			// ランチャーに登録されたパス
			path: sourcePath,
			// 解決した起動対象
			target: targetPath,
			// 見つからなかったスクリプト
			scriptPath: SCRIPT_PATH
		});
		return { action: 'continue' };
	}

	// 検査結果。失敗時は起動を続ける
	let guardResult: OutlookClassicGuardResult;

	try {
		guardResult = await RunOutlookClassicGuard(SCRIPT_PATH, 'inspect');
	} catch (error) {
		// ログへ出す失敗理由。Error 以外は文字列化する
		const MESSAGE = error instanceof Error ? error.message : String(error);

		LOGGER.Warn('Outlook classic guard failed', {
			// ランチャーに登録されたパス
			path: sourcePath,
			// 解決した起動対象
			target: targetPath,
			// 検査失敗の理由
			error: MESSAGE
		});
		return { action: 'continue' };
	}

	// ----------------------------------------------
	// 前面化するか、残留プロセスを確認する
	// ----------------------------------------------
	// 検査結果から選ぶ次の動作
	const ACTION = GetOutlookClassicLaunchAction(guardResult);

	// 既存ウィンドウを前面化する
	if (ACTION === 'activate') {
		return ActivateOutlookClassicWindow(SCRIPT_PATH, sourcePath, targetPath);
	}

	// 残留プロセスの終了確認が必要である
	if (ACTION === 'confirm-restart') {
		// ユーザーが終了して再起動を選んだか。キャンセルは false
		const CONFIRMED = await ConfirmTerminateOutlookClassic(win, guardResult);

		// ユーザーがキャンセルした
		if (!CONFIRMED) {
			LOGGER.Info('Outlook classic residual restart cancelled', {
				// ランチャーに登録されたパス
				path: sourcePath,
				// 解決した起動対象
				target: targetPath,
				// 残していた PID
				processIds: guardResult.processIds
			});
			return { action: 'cancelled', guardResult };
		}

		return TerminateOutlookClassicResidualProcess(SCRIPT_PATH, sourcePath, targetPath);
	}

	return { action: 'continue' };
}

/**
 * start コマンドのタイトルに使える安全な文字列へ整形する
 * （ダブルクォート・パーセント・改行は cmd の解釈を壊すため除去）
 * @param {string} name アプリ名
 * @returns {string} 整形後タイトル
 */
function SanitizeConsoleTitle(name: string): string {
	// クォート、パーセント、改行を空白にしたタイトル。空なら App
	const CLEANED = (name || '').replace(/["%\r\n]/g, ' ').trim();

	return CLEANED || 'App';
}

/**
 * start に渡す「インタプリタ＋引数」部分のコマンドライン文字列を組み立てる
 * スクリプト直接指定（.bat/.ps1 等）はダブルクリック相当の起動コマンドへ展開する
 * @param {string} targetPath 実行パス
 * @param {string} args 引数（.lnk 由来の場合は既にクォート済み）
 * @returns {string} コマンドライン文字列
 */
function BuildConsoleInvocation(targetPath: string, args: string): string {
	// 起動対象の拡張子。小文字
	const EXT        = PATH.extname(targetPath).toLowerCase();
	// 引数があるときだけ先頭に空白を付けた続き。無ければ空
	const ARG_SUFFIX = args ? ` ${args}` : '';

	// バッチである
	if (EXT === '.bat' || EXT === '.cmd') {
		return `cmd.exe /c "${targetPath}"${ARG_SUFFIX}`;
	}

	// PowerShell スクリプトである
	if (EXT === '.ps1') {
		return `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${targetPath}"${ARG_SUFFIX}`;
	}

	// スクリプトホストで開く拡張子である
	if (EXT === '.vbs' || EXT === '.js') {
		return `wscript.exe "${targetPath}"${ARG_SUFFIX}`;
	}

	// 既にインタプリタ（cmd.exe 等）の場合はそのまま実行する
	return `"${targetPath}"${ARG_SUFFIX}`;
}

/**
 * Start-Process -Verb RunAs に渡す実行ファイルと引数文字列を組み立てる
 * @param {string} targetPath 実行パス
 * @param {string} args 引数
 * @returns {{ filePath: string; argumentLine: string }} 起動情報
 */
function BuildElevatedInvocation(targetPath: string, args: string): { filePath: string; argumentLine: string } {
	// 起動対象の拡張子。小文字
	const EXT        = PATH.extname(targetPath).toLowerCase();
	// 引数があるときだけ先頭に空白を付けた続き。無ければ空
	const ARG_SUFFIX = args ? ` ${args}` : '';

	// バッチは cmd 経由で昇格する
	if (EXT === '.bat' || EXT === '.cmd') {
		return {
			// 昇格する実行ファイル
			filePath: 'cmd.exe',
			// /d /c のうしろに付けるバッチと引数
			argumentLine: `/d /c ${QuoteWindowsArgument(targetPath)}${ARG_SUFFIX}`
		};
	}

	// PowerShell スクリプトは powershell 経由で昇格する
	if (EXT === '.ps1') {
		return {
			// 昇格する実行ファイル
			filePath: 'powershell.exe',
			// プロファイルなしでスクリプトを開く引数
			argumentLine: ['-NoProfile', '-ExecutionPolicy Bypass', `-File ${QuoteWindowsArgument(targetPath)}${ARG_SUFFIX}`].join(' ')
		};
	}

	// スクリプトホストで開く拡張子である
	if (EXT === '.vbs' || EXT === '.js') {
		return {
			// 昇格する実行ファイル
			filePath: 'wscript.exe',
			// スクリプトパスと引数
			argumentLine: `${QuoteWindowsArgument(targetPath)}${ARG_SUFFIX}`
		};
	}

	return {
		// 昇格する実行ファイル。スクリプト以外はそのまま
		filePath: targetPath,
		// 呼び出し元の引数。空なら引数なし
		argumentLine: args
	};
}

/**
 * コンソール系ターゲットを、ウィンドウタイトルにアプリ名を設定して起動する
 * `cmd /c start "<タイトル>" ...` を使うと、bat 内部の入れ子 cmd/pwsh 呼び出しに
 * 上書きされずタイトルが保持される（エクスプローラ起動時のような識別性を担保）
 * @param {string} title ウィンドウタイトル（アプリ名）
 * @param {string} targetPath 実行パス
 * @param {string} args 引数
 * @param {string} cwd 作業ディレクトリ
 * @returns {Promise<void>}
 */
async function LaunchConsoleWithTitle(title: string, targetPath: string, args: string, cwd: string): Promise<void> {
	// cmd のタイトルに使える文字列。空なら App
	const SAFE_TITLE   = SanitizeConsoleTitle(title);
	// 作業ディレクトリがあるときだけ付ける /d。無ければ空
	const DIR_PART     = cwd ? ` /d "${cwd.replace(/\\+$/, '')}"` : '';
	// start のうしろに続けるインタプリタと引数
	const INVOCATION   = BuildConsoleInvocation(targetPath, args);
	// 外側 cmd に渡す 1 引数。start まで含めたコマンドライン
	const COMMAND_LINE = `/d /c start "${SAFE_TITLE}"${DIR_PART} ${INVOCATION}`;

	// 外側 cmd は start を呼んで即終了するだけなので非表示にする
	// start は新規コンソール（CREATE_NEW_CONSOLE）を生成するため、子ウィンドウは表示される
	await SpawnDetached('cmd.exe', [COMMAND_LINE], cwd, true, true);
}

/**
 * 解決済みターゲットを管理者権限で起動する
 * @param {string} targetPath 実行パス
 * @param {string} args 引数
 * @param {string} workingDir 作業ディレクトリ
 * @param {string} [title] コンソール系の場合に設定するウィンドウタイトル
 * @returns {Promise<void>}
 */
async function LaunchResolvedTargetAsAdmin(targetPath: string, args: string, workingDir: string, title?: string): Promise<void> {
	// Windows 以外では管理者起動を使えない
	if (process.platform !== 'win32') {
		throw new Error('管理者として実行は Windows でのみ利用できます。');
	}

	// 作業ディレクトリ。未指定なら実行ファイルのフォルダ
	const CWD = workingDir || PATH.dirname(targetPath);

	// タイトルがあり、かつコンソール系の起動である
	if (title && IsConsoleScriptTarget(targetPath)) {
		// cmd のタイトルに使える文字列。空なら App
		const SAFE_TITLE         = SanitizeConsoleTitle(title);
		// 作業ディレクトリがあるときだけ付ける /d。無ければ空
		const DIR_PART           = CWD ? ` /d "${CWD.replace(/\\+$/, '')}"` : '';
		// start のうしろに続けるインタプリタと引数
		const CONSOLE_INVOCATION = BuildConsoleInvocation(targetPath, args);
		// 外側 cmd に渡す 1 引数。start まで含めたコマンドライン
		const COMMAND_LINE       = `/d /c start "${SAFE_TITLE}"${DIR_PART} ${CONSOLE_INVOCATION}`;

		await StartProcessElevated('cmd.exe', COMMAND_LINE, CWD);
		return;
	}

	// 拡張子に応じた昇格コマンド。スクリプト以外は対象そのもの
	const INVOCATION = BuildElevatedInvocation(targetPath, args);

	await StartProcessElevated(INVOCATION.filePath, INVOCATION.argumentLine, CWD);
}

/**
 * 解決済みターゲットを別プロセスで起動する
 * @param {string} targetPath 実行パス
 * @param {string} args 引数
 * @param {string} workingDir 作業ディレクトリ
 * @param {string} [title] コンソール系の場合に設定するウィンドウタイトル
 * @param {boolean} [runAsAdmin=false] 管理者権限で起動するか
 * @returns {Promise<'runas' | 'direct' | 'shellexecute'>} 実際の起動方式
 */
async function LaunchResolvedTarget(targetPath: string, args: string, workingDir: string, title?: string, runAsAdmin = false): Promise<'runas' | 'direct' | 'shellexecute'> {
	// ----------------------------------------------
	// 管理者起動とコンソール起動
	// ----------------------------------------------
	// 作業ディレクトリ。未指定なら実行ファイルのフォルダ
	const CWD = workingDir || PATH.dirname(targetPath);

	// 管理者権限での起動である
	if (runAsAdmin) {
		await LaunchResolvedTargetAsAdmin(targetPath, args, workingDir, title);
		return 'runas';
	}

	// コンソール（黒い画面）を伴う起動は、識別しやすいようアプリ名をタイトルに表示する
	if (title && IsConsoleScriptTarget(targetPath)) {
		await LaunchConsoleWithTitle(title, targetPath, args, CWD);
		return 'direct';
	}

	// ----------------------------------------------
	// 拡張子ごとの直接起動
	// ----------------------------------------------
	// 空白区切りの引数。空文字なら空配列
	const ARG_LIST = ParseWindowsArgs(args);
	// 起動対象の拡張子。小文字
	const EXT      = PATH.extname(targetPath).toLowerCase();

	// バッチである
	if (EXT === '.bat' || EXT === '.cmd') {
		await SpawnDetached('cmd.exe', ['/d', '/c', targetPath, ...ARG_LIST], CWD);
		return 'direct';
	}

	// PowerShell スクリプトである
	if (EXT === '.ps1') {
		await SpawnDetached('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', targetPath, ...ARG_LIST], CWD);
		return 'direct';
	}

	// Edge など、ShellExecute を使わない GUI である
	if (ShouldLaunchGuiDirectly(targetPath)) {
		await SpawnDetached(targetPath, ARG_LIST, CWD);
		return 'direct';
	}

	// GUI の .exe 等は ShellExecute で起動する（CreateProcess 直起動だと
	// 未保存確認などのモーダルが前面に出ない／閉じられない症状が出ることがある）
	await LaunchExecutableViaShell(targetPath, args, CWD);
	return 'shellexecute';
}

/**
 * .lnk を ShellExecute 経由で別プロセス起動する（ダブルクリック相当）
 *
 * explorer.exe / cmd start 経由だと .lnk 内の AUMI や作業フォルダが
 * 正しく反映されず、タスクバーアイコンが崩れることがある
 * @param {string} lnkPath ショートカットパス
 * @returns {Promise<void>}
 */
async function LaunchShortcut(lnkPath: string): Promise<void> {
	// Windows では VBS から ShellExecute する
	if (process.platform === 'win32') {
		// launch-shortcut.vbs の絶対パス
		const SCRIPT_PATH = GetLaunchShortcutScriptPath();

		// 起動スクリプトが配置されていない
		if (!PathExists(SCRIPT_PATH)) {
			throw new Error(`Shortcut launcher script not found: ${SCRIPT_PATH}`);
		}

		await SpawnDetached('wscript.exe', ['//B', '//Nologo', SCRIPT_PATH, lnkPath], undefined, true);
		return;
	}

	// shell.openPath の失敗理由。空なら成功
	const OPEN_RESULT = await shell.openPath(lnkPath);

	// 失敗理由が返っている
	if (OPEN_RESULT) {
		throw new Error(OPEN_RESULT);
	}
}

/**
 * GUI 実行ファイルを ShellExecute 経由で別プロセス起動する（エクスプローラー相当）
 *
 * Node の spawn（CreateProcess）直起動だと、子アプリの未保存確認などの
 * モーダルダイアログが前面に出ず、閉じられないように見えることがある
 * @param {string} targetPath 実行パス
 * @param {string} args 引数文字列
 * @param {string} cwd 作業ディレクトリ
 * @returns {Promise<void>}
 */
async function LaunchExecutableViaShell(targetPath: string, args: string, cwd: string): Promise<void> {
	// Windows 以外はプロセスを直接起動する
	if (process.platform !== 'win32') {
		await SpawnDetached(targetPath, ParseWindowsArgs(args), cwd);
		return;
	}

	// launch-exe.vbs の絶対パス
	const SCRIPT_PATH = GetLaunchExeScriptPath();

	// 起動スクリプトが配置されていない
	if (!PathExists(SCRIPT_PATH)) {
		throw new Error(`Executable launcher script not found: ${SCRIPT_PATH}`);
	}

	await SpawnAndWait('wscript.exe', ['//B', '//Nologo', SCRIPT_PATH, targetPath, args || '', cwd || ''], undefined, true);
}

/**
 * アプリを起動する
 * @param {BrowserWindow} win メインウィンドウ
 * @param {string} appPath 実行パス
 * @param {string} args 引数
 * @param {string} workingDir 作業ディレクトリ
 * @param {'stay' | 'minimize' | 'close'} launchBehavior 起動後挙動
 * @param {string} [appName] ランチャー登録名（コンソール系のタブタイトルに使用）
 * @param {boolean} [runAsAdmin=false] 管理者権限で起動するか
 * @returns {Promise<LaunchResult>} 起動結果
 */
export async function LaunchApp(win: BrowserWindow, appPath: string, args: string, workingDir: string, launchBehavior: 'stay' | 'minimize' | 'close', appName = '', runAsAdmin = false): Promise<LaunchResult> {
	// ----------------------------------------------
	// パスを検証する
	// ----------------------------------------------
	// クォートと環境変数を展開した実行パス。空なら未指定
	const NORMALIZED_PATH = NormalizeExecutablePath(appPath);

	// exe / lnk 以外である
	if (!IsValidExecutablePath(NORMALIZED_PATH)) {
		return {
			// 呼び出し側は失敗として扱う
			success: false,
			// 拡張子が対象外である理由
			error: `Unsupported file type: ${appPath}`
		};
	}

	// 展開後のパスがディスク上に無い
	if (!PathExists(NORMALIZED_PATH)) {
		return {
			// 呼び出し側は失敗として扱う
			success: false,
			// 見つからなかったパス
			error: `Path not found: ${NORMALIZED_PATH}`
		};
	}

	try {
		// ----------------------------------------------
		// ショートカットと直接起動を分ける
		// ----------------------------------------------
		// 起動対象の拡張子。小文字
		const EXT                  = PATH.extname(NORMALIZED_PATH).toLowerCase();
		// 処理開始時刻。ミリ秒
		const STARTED_AT           = Date.now();
		// ショートカット読込にかかった時間。未読込は 0
		let readMs                 = 0;
		// 実際に起動したパス。未解決時は登録パスのまま
		let targetPath             = NORMALIZED_PATH;
		// 記録する起動方式。管理者指定が無い初期値は direct
		let launchedVia: LaunchVia = 'direct';

		// 管理者起動が指定されている
		if (runAsAdmin) {
			launchedVia = 'runas';
		}

		// ショートカットである
		if (EXT === '.lnk') {
			// .lnk のターゲットを読み取り、ターゲットを直接起動する
			// .lnk 自体を ShellExecute するとシェルのリンク解決（分散リンク追跡）が走り、
			// 環境によっては初回に数十秒ハング＆システム全体が固まる。直接起動でこれを回避する
			const READ_START = Date.now();
			// 読んだショートカット。ターゲットが無いときは null 相当
			const SHORTCUT   = await ReadShortcut(NORMALIZED_PATH);

			readMs = Date.now() - READ_START;

			// 起動先のターゲットを解決できた
			if (SHORTCUT?.target) {
				targetPath = SHORTCUT.target;

				// Outlook classic の前面化または残留確認の結果
				const PRELAUNCH_RESULT = await HandleOutlookClassicBeforeLaunch(win, NORMALIZED_PATH, SHORTCUT.target);

				// ユーザーが残留プロセスの終了をキャンセルした
				if (PRELAUNCH_RESULT.action === 'cancelled') {
					return { success: true };
				}

				// 既存ウィンドウを前面化した
				if (PRELAUNCH_RESULT.action === 'activated') {
					launchedVia = 'foreground';
				} else {
					launchedVia = await LaunchResolvedTarget(SHORTCUT.target, args || SHORTCUT.args, workingDir || SHORTCUT.cwd, appName, runAsAdmin);
				}
			} else {
				// ターゲットを解決できない（UWP/PIDL 形式等）場合のみ ShellExecute にフォールバックする
				if (runAsAdmin) {
					launchedVia = 'shortcut-runas';
					await LaunchResolvedTarget(NORMALIZED_PATH, args, workingDir, appName, true);
				} else {
					launchedVia = 'shellexecute';
					await LaunchShortcut(NORMALIZED_PATH);
				}
			}
		} else {
			// Outlook classic の前面化または残留確認の結果
			const PRELAUNCH_RESULT = await HandleOutlookClassicBeforeLaunch(win, NORMALIZED_PATH, NORMALIZED_PATH);

			// ユーザーが残留プロセスの終了をキャンセルした
			if (PRELAUNCH_RESULT.action === 'cancelled') {
				return { success: true };
			}

			// 既存ウィンドウを前面化した
			if (PRELAUNCH_RESULT.action === 'activated') {
				launchedVia = 'foreground';
			} else {
				launchedVia = await LaunchResolvedTarget(NORMALIZED_PATH, args, workingDir, appName, runAsAdmin);
			}
		}

		// ----------------------------------------------
		// 起動後の挙動と結果
		// ----------------------------------------------
		ApplyLaunchBehavior(win, launchBehavior);

		LOGGER.Info('App launched', {
			// ランチャーに登録されたパス
			path: NORMALIZED_PATH,
			// 実際に起動したパス
			target: targetPath,
			// 使った起動方式
			via: launchedVia,
			// 管理者起動を指定したか
			runAsAdmin,
			// ショートカット読込の所要時間。単位はミリ秒。未読込は 0
			readMs,
			// 検証から起動完了までの所要時間。単位はミリ秒
			totalMs: Date.now() - STARTED_AT
		});
		return { success: true };
	} catch (error) {
		// ログと戻り値に載せる失敗理由。Error 以外は文字列化する
		const MESSAGE = error instanceof Error ? error.message : String(error);

		LOGGER.Error('App launch failed', { path: appPath, error: MESSAGE });

		return {
			// 呼び出し側は失敗として扱う
			success: false,
			// 起動処理が投げた理由
			error: MESSAGE
		};
	}
}
