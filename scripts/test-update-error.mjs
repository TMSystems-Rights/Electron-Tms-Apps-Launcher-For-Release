/**
 * 更新失敗メッセージの文言を、dist の updater に対して検証する
 * ファイルは書かない。終了コード 0 は成功、アサーション失敗は 1
 * @file
 */
import ASSERT from 'node:assert/strict';
import { createRequire } from 'node:module';
import PATH from 'node:path';
import { fileURLToPath } from 'node:url';

/** dist を require するための関数。ESM からは createRequire で取る */
const REQUIRE                                                   = createRequire(import.meta.url);
/** リポジトリルート。dist の updater をここから読む */
const ROOT_DIR                                                  = PATH.resolve(PATH.dirname(fileURLToPath(import.meta.url)), '..');
/** 検証するメッセージ整形。このスクリプトはファイルを書かない */
const { FormatUpdateErrorMessage: FORMAT_UPDATE_ERROR_MESSAGE } = REQUIRE(PATH.join(ROOT_DIR, 'dist', 'main', 'updater.js'));

ASSERT.match(FORMAT_UPDATE_ERROR_MESSAGE('sha512 checksum mismatch, expected abc, got def'), /検証に失敗/);
ASSERT.match(FORMAT_UPDATE_ERROR_MESSAGE('Cannot parse blockmap "foo.blockmap", error: incorrect header check'), /差分情報/);
ASSERT.equal(FORMAT_UPDATE_ERROR_MESSAGE('network timeout'), 'アップデートのダウンロードに失敗しました: network timeout');

console.log('test-update-error: all assertions passed');
