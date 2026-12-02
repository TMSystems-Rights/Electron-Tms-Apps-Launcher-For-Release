/**
 * アイコンキャッシュの読み書きを、一時 userData 上で検証する
 * 本番の userData は変更しない。終了コード 0 は成功、アサーション失敗は 1
 * @file
 */
import ASSERT from 'node:assert/strict';
import CRYPTO from 'node:crypto';
import FS from 'node:fs';
import OS from 'node:os';
import PATH from 'node:path';
import { app } from 'electron';
import { BuildResolvedIconCacheKey, GetIconCacheDir, ReadIconFromDiskCache, WriteIconToDiskCache } from '../dist/main/icon-cache.js';

/** 1x1 透明 PNG */
const TINY_PNG_BASE64   = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
/** キャッシュへ書く data URL。中身は直上の 1x1 透明 PNG。空にはしない */
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;

/**
 * キャッシュキーから PNG ファイルパスを導出する
 * @param {string} userDataDir userData
 * @param {string} cacheKey キャッシュキー
 * @returns {string} PNG パス
 */
function ExpectedCacheFilePath(userDataDir, cacheKey) {
	// キャッシュキーの SHA-256。ファイル名に使い、キー文字列そのものはパスに出さない
	const HASH = CRYPTO.createHash('sha256').update(cacheKey, 'utf8').digest('hex');

	return PATH.join(userDataDir, 'icon-cache', `${HASH}.png`);
}

/** このテスト専用の userData。本番の userData は指さない。終了時に消す */
const TEMP_DIR = FS.mkdtempSync(PATH.join(OS.tmpdir(), 'tms-al-icon-cache-'));

app.setPath('userData', TEMP_DIR);

app.whenReady().then(() => {
	try {
		// キャッシュキーの元パス。実在しなくてよい
		const SAMPLE_PATH = 'C:\\Apps\\Example.lnk';
		// 解決に使う更新時刻。単位はミリ秒。変えると別キーになる
		const MTIME       = 1_700_000_000_000;
		// パスと更新時刻から作るキャッシュキー
		const CACHE_KEY   = BuildResolvedIconCacheKey(SAMPLE_PATH, MTIME);

		ASSERT.equal(CACHE_KEY, `resolved:${SAMPLE_PATH}:${MTIME}`);
		ASSERT.equal(GetIconCacheDir(), PATH.join(TEMP_DIR, 'icon-cache'));
		ASSERT.equal(ReadIconFromDiskCache(CACHE_KEY), null);

		// 小さな PNG をディスクのキャッシュへ書き込む
		WriteIconToDiskCache(CACHE_KEY, TINY_PNG_DATA_URL);

		// 期待する PNG の絶対パス。userData の icon-cache 配下
		const CACHE_FILE = ExpectedCacheFilePath(TEMP_DIR, CACHE_KEY);

		ASSERT.ok(FS.existsSync(CACHE_FILE), 'cache png should exist');

		// 読み戻した data URL。ファイルが壊れているか無いときは null
		const ROUND_TRIP = ReadIconFromDiskCache(CACHE_KEY);

		ASSERT.ok(ROUND_TRIP?.startsWith('data:image/png;base64,'), 'round trip should be data url');

		// ディスク上の PNG バイト列
		const WRITTEN  = FS.readFileSync(CACHE_FILE);
		// テストが書いた PNG。data URL の中身と一致するはず
		const EXPECTED = Buffer.from(TINY_PNG_BASE64, 'base64');

		ASSERT.deepEqual(WRITTEN, EXPECTED);

		// 更新時刻を 1 ミリ秒ずらしたキー。前のファイルには当たらない
		const NEW_MTIME_KEY = BuildResolvedIconCacheKey(SAMPLE_PATH, MTIME + 1);

		ASSERT.equal(ReadIconFromDiskCache(NEW_MTIME_KEY), null, 'mtime change should miss cache');

		console.log('test-icon-cache: all assertions passed');
		app.exit(0);
	} catch (error) {
		console.error(error);
		app.exit(1);
	} finally {
		FS.rmSync(TEMP_DIR, {
			// 中のキャッシュファイルも消す
			recursive: true,
			// 既に無い場合はエラーにしない
			force: true
		});
	}
});
