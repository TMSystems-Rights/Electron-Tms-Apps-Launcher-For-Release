/**
 * 起動直後にポータブル判定ファイルを見て、userData を exe の隣へ切り替える
 * 保存先へ書けないときは、他の初期化より前にプロセスを終了する
 * @file
 */
import FS from 'node:fs';
import PATH from 'node:path';
import { app, dialog } from 'electron';
import { DetectPortableMode, ProbeWritableDirectory, ResolvePortableDataPaths, type PortableDataPaths } from './portable-mode';

/** ポータブル実行中フラグ */
let portableActive = false;

/** ポータブル exe ディレクトリ */
let portableExeDir: string | null = null;

/**
 * ポータブル実行中か返す
 * @returns {boolean} ポータブルなら true
 */
export function IsPortableRuntime(): boolean {
	return portableActive;
}

/**
 * ポータブル exe ディレクトリを返す
 * @returns {string | null} exe ディレクトリ
 */
export function GetPortableExeDir(): string | null {
	return portableExeDir;
}

/**
 * ポータブル用サブディレクトリを作成する
 * @param {PortableDataPaths} paths 保存先
 */
function EnsurePortableSubdirectories(paths: PortableDataPaths): void {
	// userData 以下と backups。backups は paths に無いのでここで足す
	const DIRECTORIES = [paths.userData, paths.sessionData, paths.logs, paths.crashDumps, paths.temp, paths.iconCache, PATH.join(paths.userData, 'backups')];

	// 1 件のディレクトリ。既にあっても再帰作成は失敗にしない
	for (const DIRECTORY of DIRECTORIES) {
		FS.mkdirSync(DIRECTORY, {
			// 親が無くてもまとめて作る
			recursive: true
		});
	}
}

/**
 * 書き込み不可時のエラーを表示して終了する
 * @param {string} detail 詳細
 */
function ExitBecauseDataDirIsNotWritable(detail: string): void {
	dialog.showErrorBox('TMS-AppsLauncher', ['展開先へ書き込めないため、TMS-AppsLauncher を起動できません。', '', detail, '', '読み取り専用メディアや書き込み権限のないフォルダでは使用できません。', '設定やログを顧客端末のユーザーフォルダへ退避することはありません。'].join('\n'));
	app.exit(1);
}

/**
 * 判定ファイルがあれば起動最初期に保存先を切り替える
 * configureDevUserData / logger.init / 単一インスタンスロックより前に呼ぶ
 * @returns {boolean} ポータブルとして適用したら true
 */
export function ApplyPortableRuntimeIfNeeded(): boolean {
	// このプロセスの exe。判定ファイルは同じフォルダ。cwd は見ない
	const EXEC_PATH = process.execPath;

	// 判定ファイルが無い。通常の userData のまま続ける
	if (!DetectPortableMode(EXEC_PATH)) {
		return false;
	}

	// exe のあるディレクトリ。保存先の基準。空にはならない
	const EXE_DIR = PATH.dirname(EXEC_PATH);
	// data 以下のパス一式。userData は exe 隣の data
	const PATHS   = ResolvePortableDataPaths(EXE_DIR);
	// userData へ書けたか。失敗時だけ error が入る
	const PROBE   = ProbeWritableDirectory(PATHS.userData);

	// 書けない。他の場所へ逃がさず終了する。error が空なら固定文言
	if (!PROBE.ok) {
		ExitBecauseDataDirIsNotWritable(PROBE.error ?? 'data フォルダへ書き込めません。');
		return false;
	}

	// -------------------------------------------------
	// サブディレクトリを作り、Electron のパスを exe 隣へ切り替える
	// -------------------------------------------------
	EnsurePortableSubdirectories(PATHS);
	app.setPath('userData', PATHS.userData);
	app.setPath('sessionData', PATHS.sessionData);
	app.setPath('logs', PATHS.logs);
	app.setPath('crashDumps', PATHS.crashDumps);
	app.setPath('temp', PATHS.temp);
	process.env.TEMP = PATHS.temp;
	process.env.TMP  = PATHS.temp;
	portableActive   = true;
	portableExeDir   = EXE_DIR;

	return true;
}
