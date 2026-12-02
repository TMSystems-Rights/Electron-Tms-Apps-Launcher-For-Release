/**
 * ポータブル判定、保存先、更新方式を dist の portable-mode に対して検証する
 * 一時ディレクトリ以外は変更しない。終了コード 0 は成功、アサーション失敗は 1
 * @file
 */
import ASSERT from 'node:assert/strict';
import CRYPTO from 'node:crypto';
import FS from 'node:fs';
import OS from 'node:os';
import PATH from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/** dist を require する関数。ESM からは createRequire で取る */
const REQUIRE                                                                                                                                                                                                                                                                                                                                                       = createRequire(import.meta.url);
/** リポジトリルート。dist のモジュールをここから読む */
const ROOT_DIR                                                                                                                                                                                                                                                                                                                                                      = PATH.resolve(PATH.dirname(fileURLToPath(import.meta.url)), '..');
/** ポータブル判定と保存先。一時ディレクトリ以外は変えない */
const { DetectPortableMode: DETECT_PORTABLE_MODE, IsFlattenedDataDir: IS_FLATTENED_DATA_DIR, ProbeWritableDirectory: PROBE_WRITABLE_DIRECTORY, ResolveDefaultDataDir: RESOLVE_DEFAULT_DATA_DIR, ResolvePortableDataPaths: RESOLVE_PORTABLE_DATA_PATHS, ResolvePortableMarkerPath: RESOLVE_PORTABLE_MARKER_PATH, ResolveUpdateCheckMode: RESOLVE_UPDATE_CHECK_MODE } = REQUIRE(PATH.join(ROOT_DIR, 'dist', 'main', 'portable-mode.js'));
/** 版比較と Releases の tag 取得 */
const { CompareNormalizedVersions: COMPARE_NORMALIZED_VERSIONS, IsNewerRelease: IS_NEWER_RELEASE, NormalizeVersionTag: NORMALIZE_VERSION_TAG, ParseLatestReleaseTag: PARSE_LATEST_RELEASE_TAG, FetchLatestReleaseTag: FETCH_LATEST_RELEASE_TAG }                                                                                                                    = REQUIRE(PATH.join(ROOT_DIR, 'dist', 'main', 'github-release.js'));
/** 公式ポータル URL の許可判定。任意 URL は開かない */
const { PRODUCTION_PORTAL_URL, GetOfficialPortalUrl: GET_OFFICIAL_PORTAL_URL, IsAllowedOfficialPortalUrl: IS_ALLOWED_OFFICIAL_PORTAL_URL, ResolvePortalEnvironment: RESOLVE_PORTAL_ENVIRONMENT }                                                                                                                                                                    = REQUIRE(PATH.join(ROOT_DIR, 'dist', 'main', 'portal-url.js'));
/** ポータブル更新失敗の文言 */
const { FormatPortableUpdateErrorMessage: FORMAT_PORTABLE_UPDATE_ERROR_MESSAGE }                                                                                                                                                                                                                                                                                    = REQUIRE(PATH.join(ROOT_DIR, 'dist', 'main', 'updater.js'));

/**
 * 成功する GitHub Releases 応答を返す
 * @returns {Promise<{ ok: true, json: () => Promise<{ tag_name: string, assets: { name: string }[] }> }>} 応答
 */
async function MockGithubLatestOk() {
	return {
		// HTTP 成功。本文は readOkReleaseJson が返す
		ok: true,
		// リリース JSON を後から読む
		json: ReadOkReleaseJson
	};
}

/**
 * 成功 JSON を返す
 * @returns {Promise<{ tag_name: string, assets: { name: string }[] }>} JSON
 */
async function ReadOkReleaseJson() {
	return {
		// 比較に使う tag。v 付き
		tag_name: 'v9.9.9',
		// 無視する asset。タグ解析には使わない
		assets: [
			{
				// インストーラ名。このテストでは中身を見ない
				name: 'ignore.exe'
			}
		]
	};
}

/**
 * 403 応答を返す
 * @returns {Promise<{ ok: false, status: number, json: () => Promise<Record<string, never>> }>} 応答
 */
async function MockGithubLatestForbidden() {
	return {
		// HTTP 失敗
		ok: false,
		// 認証または権限エラー
		status: 403,
		// 本文は空オブジェクト
		json: ReadEmptyJson
	};
}

/**
 * 空 JSON を返す
 * @returns {Promise<Record<string, never>>} JSON
 */
async function ReadEmptyJson() {
	return {};
}

/**
 * 403 になる API 呼び出し
 * @returns {Promise<string>} tag_name
 */
function FetchForbiddenLatestTag() {
	return FETCH_LATEST_RELEASE_TAG({
		// 403 を返す差し替え。ネットワークへは出さない
		fetchImpl: MockGithubLatestForbidden
	});
}

/**
 * ZIP 一覧を正規化する
 * @param {string} stdout PowerShell 出力
 * @returns {string[]} エントリ名
 */
function ParseZipListing(stdout) {
	// 正規化したエントリ名。空行は捨てる
	const ENTRIES = [];

	// ZIP 一覧の 1 行。区切りは CR LF でも LF でもよい
	for (const RAW of stdout.split(/\r?\n/u)) {
		// 前後空白を除き、バックスラッシュをスラッシュにしたパス。空行は入れない
		const LINE = RAW.trim().replace(/\\/gu, '/');

		// 空行はエントリにしない
		if (LINE) {
			ENTRIES.push(LINE);
		}
	}

	return ENTRIES;
}

/**
 * data 配下のエントリがあるか判定する
 * @param {string[]} entries ZIP エントリ
 * @returns {boolean} あれば true
 */
function HasPortableDataEntries(entries) {
	// ZIP 内の 1 エントリ。data 配下ならポータブル同梱データがある
	for (const ENTRY of entries) {
		// data ディレクトリそのもの、またはその配下。どちらか一方で同梱とみなす
		if (ENTRY === 'TMS-AppsLauncher/data' || ENTRY.startsWith('TMS-AppsLauncher/data/')) {
			return true;
		}
	}

	return false;
}

/**
 * ポータブル関連の単体テストを実行する
 * @returns {Promise<void>}
 */
async function RunPortableTests() {
	// テスト後に戻す作業ディレクトリ。一時ディレクトリへ移る
	const PREVIOUS_CWD = process.cwd();
	// このテスト専用の一時ルート。終了時に消す
	const TEMP_ROOT    = FS.mkdtempSync(PATH.join(OS.tmpdir(), 'tms-al-portable-'));

	try {
		// 偽の exe があるディレクトリ。マーカーもここへ置く
		const EXE_DIR   = PATH.join(TEMP_ROOT, 'launch-dir');
		// exe とは別の作業ディレクトリ。マーカーが無い側
		const OTHER_CWD = PATH.join(TEMP_ROOT, 'other-cwd');
		// 壊した JSON のマーカー。中身が不正でもポータブルとみなす
		const MARKER    = PATH.join(EXE_DIR, 'portable-mode.json');
		// 実在しなくてよい偽の exe パス
		const EXEC_PATH = PATH.join(EXE_DIR, 'TmsAppLauncher.exe');

		FS.mkdirSync(EXE_DIR, { recursive: true });
		FS.mkdirSync(OTHER_CWD, { recursive: true });
		FS.writeFileSync(EXEC_PATH, 'fake-exe', 'utf8');
		FS.writeFileSync(MARKER, '{ not-json', 'utf8');

		process.chdir(OTHER_CWD);

		ASSERT.equal(RESOLVE_PORTABLE_MARKER_PATH(EXEC_PATH), MARKER, 'marker path must be next to execPath');
		ASSERT.equal(DETECT_PORTABLE_MODE(EXEC_PATH), true, 'broken JSON still counts as portable');
		ASSERT.equal(DETECT_PORTABLE_MODE(PATH.join(OTHER_CWD, 'TmsAppLauncher.exe')), false, 'missing marker is not portable');

		// ポータブル時の userData と dataDir。exe 隣の data を指す
		const PATHS = RESOLVE_PORTABLE_DATA_PATHS(EXE_DIR);

		ASSERT.equal(PATHS.userData, PATH.join(EXE_DIR, 'data'));
		ASSERT.equal(PATHS.dataDir, PATHS.userData);
		ASSERT.equal(IS_FLATTENED_DATA_DIR(PATHS.dataDir, PATHS.userData), true);
		ASSERT.equal(PATH.join(PATHS.userData, 'data', 'launcher-data.json'), PATH.join(EXE_DIR, 'data', 'data', 'launcher-data.json'));
		ASSERT.notEqual(PATH.join(PATHS.dataDir, 'launcher-data.json'), PATH.join(EXE_DIR, 'data', 'data', 'launcher-data.json'));

		// インストーラ版の userData。ポータブルの data とは別
		const INSTALLER_USER_DATA = PATH.join(TEMP_ROOT, 'appdata', 'tms-app-launcher');
		// インストーラ版の data ディレクトリ。userData の下の data
		const INSTALLER_DATA_DIR  = RESOLVE_DEFAULT_DATA_DIR(INSTALLER_USER_DATA, false);

		ASSERT.equal(INSTALLER_DATA_DIR, PATH.join(INSTALLER_USER_DATA, 'data'));
		ASSERT.equal(IS_FLATTENED_DATA_DIR(INSTALLER_DATA_DIR, INSTALLER_USER_DATA), false);
		ASSERT.equal(PATH.join(INSTALLER_DATA_DIR, 'launcher-data.json'), PATH.join(INSTALLER_USER_DATA, 'data', 'launcher-data.json'));
		ASSERT.equal(RESOLVE_DEFAULT_DATA_DIR(PATHS.userData, true), PATHS.userData);

		ASSERT.equal(RESOLVE_UPDATE_CHECK_MODE(true, true), 'github-release-api');
		ASSERT.equal(RESOLVE_UPDATE_CHECK_MODE(true, false), 'electron-updater');
		ASSERT.equal(RESOLVE_UPDATE_CHECK_MODE(false, false), 'disabled');
		ASSERT.equal(RESOLVE_UPDATE_CHECK_MODE(false, true), 'github-release-api', 'portable must never use electron-updater');

		// 書き込み探針の結果。一時ディレクトリなので成功するはず
		const PROBE_OK = PROBE_WRITABLE_DIRECTORY(PATH.join(TEMP_ROOT, 'writable-data'));

		ASSERT.equal(PROBE_OK.ok, true);

		ASSERT.equal(NORMALIZE_VERSION_TAG('v1.8.0'), '1.8.0');
		ASSERT.equal(NORMALIZE_VERSION_TAG('1.8.0'), '1.8.0');
		ASSERT.equal(COMPARE_NORMALIZED_VERSIONS('v1.8.0', '1.7.4') > 0, true);
		ASSERT.equal(IS_NEWER_RELEASE('v1.8.0', '1.8.0'), false);
		ASSERT.equal(IS_NEWER_RELEASE('v1.7.4', '1.8.0'), false);
		ASSERT.equal(IS_NEWER_RELEASE('1.8.1', 'v1.8.0'), true);
		ASSERT.equal(PARSE_LATEST_RELEASE_TAG({ tag_name: 'v1.8.0' }), 'v1.8.0');

		ASSERT.equal(
			await FETCH_LATEST_RELEASE_TAG({
				// 成功 JSON を返す差し替え。ネットワークへは出さない
				fetchImpl: MockGithubLatestOk
			}),
			'v9.9.9'
		);

		await ASSERT.rejects(FetchForbiddenLatestTag, /HTTP 403/);

		ASSERT.equal(RESOLVE_PORTAL_ENVIRONMENT({ isPackaged: false }), 'development');
		ASSERT.equal(RESOLVE_PORTAL_ENVIRONMENT({ isPackaged: false, envValue: 'production' }), 'development');
		ASSERT.equal(RESOLVE_PORTAL_ENVIRONMENT({ isPackaged: true }), 'production');
		ASSERT.equal(RESOLVE_PORTAL_ENVIRONMENT({ isPackaged: true, envValue: 'staging' }), 'production');
		ASSERT.equal(RESOLVE_PORTAL_ENVIRONMENT({ isPackaged: true, envValue: 'development' }), 'development');
		// 開発用ポータル。本番 URL と違うときだけ開発環境で許可する
		const TEST_DEVELOPMENT_PORTAL_URL = 'https://portal.dev.example/preview/#apps';
		ASSERT.equal(GET_OFFICIAL_PORTAL_URL('development', TEST_DEVELOPMENT_PORTAL_URL), TEST_DEVELOPMENT_PORTAL_URL);
		ASSERT.equal(GET_OFFICIAL_PORTAL_URL('development', ''), PRODUCTION_PORTAL_URL);
		ASSERT.equal(GET_OFFICIAL_PORTAL_URL('production', TEST_DEVELOPMENT_PORTAL_URL), PRODUCTION_PORTAL_URL);
		ASSERT.equal(IS_ALLOWED_OFFICIAL_PORTAL_URL(TEST_DEVELOPMENT_PORTAL_URL, ''), false);
		ASSERT.equal(IS_ALLOWED_OFFICIAL_PORTAL_URL(TEST_DEVELOPMENT_PORTAL_URL, TEST_DEVELOPMENT_PORTAL_URL), true);
		ASSERT.equal(IS_ALLOWED_OFFICIAL_PORTAL_URL(PRODUCTION_PORTAL_URL, ''), true);
		ASSERT.equal(IS_ALLOWED_OFFICIAL_PORTAL_URL('http://tm-systems.jp/#apps', ''), false);
		ASSERT.equal(IS_ALLOWED_OFFICIAL_PORTAL_URL('https://evil.example/#apps', ''), false);
		ASSERT.equal(IS_ALLOWED_OFFICIAL_PORTAL_URL('https://tm-systems.jp/secret', ''), false);
		ASSERT.equal(IS_ALLOWED_OFFICIAL_PORTAL_URL('https://tm-systems.jp/?next=https://evil.example', ''), false);
		ASSERT.match(FORMAT_PORTABLE_UPDATE_ERROR_MESSAGE('timeout'), /確認に失敗/);

		// 偽の win-unpacked。ZIP に入れる元
		const FAKE_UNPACKED = PATH.join(TEMP_ROOT, 'win-unpacked');
		// ZIP の出力先。一時ディレクトリの中
		const FAKE_OUTPUT   = PATH.join(TEMP_ROOT, 'portable-out');

		FS.mkdirSync(PATH.join(FAKE_UNPACKED, 'resources'), { recursive: true });
		FS.writeFileSync(PATH.join(FAKE_UNPACKED, 'TmsAppLauncher.exe'), 'exe', 'utf8');
		FS.writeFileSync(PATH.join(FAKE_UNPACKED, 'app-update.yml'), 'should-exclude', 'utf8');
		FS.writeFileSync(PATH.join(FAKE_UNPACKED, 'resources', 'app.asar'), 'asar', 'utf8');
		FS.mkdirSync(PATH.join(FAKE_UNPACKED, 'data'), { recursive: true });
		FS.writeFileSync(PATH.join(FAKE_UNPACKED, 'data', 'launcher-data.json'), '{}', 'utf8');

		// パッケージスクリプトの結果。status が 0 以外なら失敗
		const PACKED = spawnSync('pwsh', ['-NoProfile', '-File', PATH.join(ROOT_DIR, 'scripts', 'package-portable.ps1'), '-ProjectRoot', ROOT_DIR, '-Version', '9.9.9-test', '-WinUnpackedDir', FAKE_UNPACKED, '-OutputDir', FAKE_OUTPUT], {
			// 標準出力を文字列で受け取る。コンソールのコードページには依存しない
			encoding: 'utf8'
		});

		ASSERT.equal(PACKED.status, 0, PACKED.stderr || PACKED.stdout);
		// できた ZIP。バージョンはテスト用の 9.9.9-test
		const ZIP_PATH  = PATH.join(FAKE_OUTPUT, 'TmsAppLauncher-9.9.9-test-portable-x64.zip');
		// ZIP の SHA-256 を書いた隣のファイル
		const HASH_PATH = `${ZIP_PATH}.sha256`;

		ASSERT.equal(FS.existsSync(ZIP_PATH), true);
		ASSERT.equal(FS.existsSync(HASH_PATH), true);

		// ZIP のバイト列。ハッシュ計算の入力
		const ZIP_BUFFER = FS.readFileSync(ZIP_PATH);
		// 計算した SHA-256。16 進小文字
		const DIGEST     = CRYPTO.createHash('sha256').update(ZIP_BUFFER).digest('hex');
		// .sha256 ファイルの本文。末尾改行は除く
		const HASH_TEXT  = FS.readFileSync(HASH_PATH, 'utf8').trim();

		ASSERT.equal(HASH_TEXT, `${DIGEST}  TmsAppLauncher-9.9.9-test-portable-x64.zip`);

		// ZIP エントリ一覧の取得結果。status が 0 以外なら失敗
		const LISTING = spawnSync('pwsh', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.IO.Compression.FileSystem; $z = [System.IO.Compression.ZipFile]::OpenRead('${ZIP_PATH.replace(/'/g, "''")}'); $z.Entries.FullName; $z.Dispose()`], {
			// エントリ名を文字列で受け取る
			encoding: 'utf8'
		});

		ASSERT.equal(LISTING.status, 0, LISTING.stderr || LISTING.stdout);

		// スラッシュ区切りにしたエントリ名。空行は含まない
		const ENTRIES = ParseZipListing(LISTING.stdout);

		ASSERT.equal(ENTRIES.includes('TMS-AppsLauncher/TmsAppLauncher.exe'), true);
		ASSERT.equal(ENTRIES.includes('TMS-AppsLauncher/portable-mode.json'), true);
		ASSERT.equal(ENTRIES.includes('TMS-AppsLauncher/README-PORTABLE.txt'), true);
		ASSERT.equal(ENTRIES.includes('TMS-AppsLauncher/app-update.yml'), false);
		ASSERT.equal(HasPortableDataEntries(ENTRIES), false);

		console.log('test-portable: all assertions passed');
	} finally {
		process.chdir(PREVIOUS_CWD);
		FS.rmSync(TEMP_ROOT, { recursive: true, force: true });
	}
}

await RunPortableTests();
