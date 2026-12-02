/**
 * ランチャー画面の表示と操作を Electron 上で検証する
 * 一時 userData 以外の保存データは変更しない。終了コード 0 は成功、失敗は 1
 * @file
 */
import FS from 'node:fs';
import OS from 'node:os';
import PATH from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { RegisterIpcHandlers } from '../dist/main/ipc.js';

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');

/** リポジトリルート。dist の画面と preload をここから読む */
const ROOT_DIR      = PATH.resolve(PATH.dirname(fileURLToPath(import.meta.url)), '..');
/** このテスト専用の userData。本番の保存データは変えない */
const USER_DATA_DIR = FS.mkdtempSync(PATH.join(OS.tmpdir(), 'tms-app-launcher-ui-'));
/** launcher-data.json を置く data。userData の直下 */
const DATA_DIR      = PATH.join(USER_DATA_DIR, 'data');

app.setPath('userData', USER_DATA_DIR);
FS.mkdirSync(DATA_DIR, { recursive: true });
FS.writeFileSync(
	PATH.join(DATA_DIR, 'launcher-data.json'),
	JSON.stringify(
		{
			schemaVersion: 1,
			settings: {
				toggleInitialState: 'expandAll',
				groupExpandedStates: { 'g-dev': false, 'g-chat': true },
				window: { width: 760, height: 720 },
				appearance: 'light',
				launchBehavior: 'stay',
				rememberWindowSizeOnLaunch: false,
				paneCount: 2,
				uncategorizedPane: 'left'
			},
			groups: [
				{ id: 'g-dev', name: '開発', order: 0, isUncategorized: false, pane: 'left' },
				{ id: 'g-chat', name: '連絡', order: 0, isUncategorized: false, pane: 'right' }
			],
			apps: [
				{ id: 'a-code', name: 'Visual Studio Code', path: 'C:\\Tools\\Code.exe', args: '', workingDir: '', iconMode: 'auto', customIconPath: '', groupId: 'g-dev', order: 0 },
				{ id: 'a-edge', name: 'TAME Sort Utility', path: 'C:\\Program Files\\TameSort.exe', args: '', workingDir: '', iconMode: 'auto', customIconPath: '', groupId: 'g-dev', order: 1 },
				{ id: 'a-teams', name: 'Microsoft Teams', path: 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WindowsApps\\ms-teams.exe', args: '', workingDir: '', iconMode: 'auto', customIconPath: '', groupId: 'g-chat', order: 0 },
				{ id: 'a-teams-short', name: 'ms-teams', path: 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WindowsApps\\ms-teams.exe', args: '', workingDir: '', iconMode: 'auto', customIconPath: '', groupId: 'g-chat', order: 1 }
			]
		},
		null,
		2
	),
	'utf8'
);

app.whenReady()
	.then(async () => {
		RegisterIpcHandlers();

		// 画面を載せる非表示ウィンドウ。テストが終わったら破棄する
		const WIN = new BrowserWindow({
			// テスト中はウィンドウを出さない
			show: false,
			// ランチャー本体と同じタイトルバーなし
			titleBarStyle: 'hidden',
			// 描画プロセスの隔離。preload だけが launcherApi を渡す
			webPreferences: {
				// ビルド済み preload
				preload: PATH.join(ROOT_DIR, 'dist', 'preload', 'preload.js'),
				// ページから Node を直接触らせない
				contextIsolation: true,
				// レンダラーをサンドボックスにする
				sandbox: true
			}
		});

		await WIN.loadFile(PATH.join(ROOT_DIR, 'dist', 'renderer', 'index.html'));
		await new Promise((resolve) => setTimeout(resolve, 1200));

		// ページ内の操作結果。期待と違うときは passed が false
		const RESULT = await WIN.webContents.executeJavaScript(`(async () => {
		// 検索入力。文字単位の検索から始める
		const INPUT = document.getElementById('tmsAlSearchInput');
		// 検索結果リスト。オプションと仕切りをここから読む
		const RESULTS = document.getElementById('tmsAlSearchResults');
		INPUT.value = 'v c s';
		INPUT.dispatchEvent(new Event('input', { bubbles: true }));

		// 先頭の検索結果。該当なしのときは null
		const OPTION = RESULTS.querySelector('[role="option"]');
		// 文字単位検索の初期表示
		const INITIAL = {
			// オプション全体の文字。グループ名、アプリ名、ファイル名が連結される
			resultText: OPTION?.textContent,
			// 行ごとの文字。1 行目が名前、2 行目がファイル名
			lineTexts: [...OPTION?.querySelectorAll('.tms-al-search-option-line') ?? []].map((line) => line.textContent),
			// 1 文字強調の個数。v c s なら 3
			characterHighlights: OPTION?.querySelectorAll('.tms-al-search-highlight-character').length,
			// 選択できる結果件数。仕切りは含まない
			resultCount: RESULTS.querySelectorAll('[role="option"]').length,
		};
		// 検索から起動したアプリ ID。クリックと Enter の両方
		const LAUNCH_IDS = [];
		// 起動呼び出し。管理者起動かどうかも残す
		const LAUNCH_CALLS = [];
		TMS_AL.ScreenMain.LaunchApp = async (appId, options) => {
			LAUNCH_IDS.push(appId);
			LAUNCH_CALLS.push({ appId, runAsAdmin: options?.runAsAdmin === true });
		};
		INPUT.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		INPUT.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		OPTION?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		OPTION?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
		// 検索操作だけで起動した ID。このあとコンテキストメニュー分は混ぜない
		const SEARCH_LAUNCH_IDS = LAUNCH_IDS.slice();

		await TMS_AL.ScreenMain.HandleAppContextMenuAction('a-code', 'runAsAdmin');
		// 最後の起動呼び出し。管理者起動であることを見る
		const CONTEXT_ACTION = LAUNCH_CALLS[LAUNCH_CALLS.length - 1];

		// 開発グループ。検索プレビューで開く
		const GROUP = document.querySelector('[data-group-id="g-dev"]');
		// Visual Studio Code の行。プレビュー強調の対象
		const ROW = document.querySelector('[data-app-id="a-code"]');
		// 検索プレビュー中の見た目と、保存している開閉
		const PREVIEW = {
			// プレビューでグループが開いているか
			groupExpanded: GROUP?.classList.contains('tms-al-group-expanded'),
			// 行が検索プレビュー強調か
			rowHighlighted: ROW?.classList.contains('tms-al-app-row-search-preview'),
			// 保存上の開閉。プレビューでは変えないので false のまま
			persistedState: TMS_AL.ScreenMain._groupExpanded['g-dev'],
		};

		INPUT.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		// Escape 後の検索欄と、プレビューで開いたグループ
		const CLEARED = {
			// 検索文字。空になっているはず
			inputValue: INPUT.value,
			// 結果リストが隠れているか
			resultsHidden: RESULTS.hidden,
			// プレビューで開いたグループが閉じ戻ったか
			groupExpanded: GROUP?.classList.contains('tms-al-group-expanded'),
		};

		INPUT.value = 'teams';
		INPUT.dispatchEvent(new Event('input', { bubbles: true }));
		// teams 検索。部分一致 2 件と、仕切りの向こうの文字一致 1 件
		const TEAMS_SEARCH = {
			// 各オプションの全文
			labels: [...RESULTS.querySelectorAll('[role="option"]')].map((option) => option.textContent),
			// 各オプションの行テキスト
			lineTexts: [...RESULTS.querySelectorAll('[role="option"]')].map((option) => (
				[...option.querySelectorAll('.tms-al-search-option-line')].map((line) => line.textContent)
			)),
			// 連続部分一致の強調個数。文字一致の件は 0
			partialHighlightCounts: [...RESULTS.querySelectorAll('[role="option"]')].map((option) => (
				option.querySelectorAll('.tms-al-search-highlight:not(.tms-al-search-highlight-character)').length
			)),
			// 1 文字強調の個数。部分一致の件は 0
			characterHighlightCounts: [...RESULTS.querySelectorAll('[role="option"]')].map((option) => (
				option.querySelectorAll('.tms-al-search-highlight-character').length
			)),
			// 部分一致と文字一致の境目があるか
			hasSeparator: RESULTS.querySelector('.tms-al-search-separator') !== null,
			// 選択できる結果件数
			resultCount: RESULTS.querySelectorAll('[role="option"]').length,
		};

		// すべて折りたたむボタン。グローバル Escape のフォーカス先
		const BTN_COLLAPSE_ALL = document.getElementById('tmsAlBtnCollapseAll');
		BTN_COLLAPSE_ALL?.focus();
		BTN_COLLAPSE_ALL?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		// 検索欄以外の Escape で検索だけ消え、フォーカスはボタンに残る
		const GLOBAL_CLEARED = {
			// 検索文字。空になっているはず
			inputValue: INPUT.value,
			// 結果リストが隠れているか
			resultsHidden: RESULTS.hidden,
			// Escape 後もフォーカスが残る要素 ID
			activeElementId: document.activeElement?.id,
		};

		// すべて展開するボタン。ウィンドウフォーカスでは検索へ移る
		const BTN_EXPAND_ALL = document.getElementById('tmsAlBtnExpandAll');
		BTN_EXPAND_ALL?.focus();
		window.dispatchEvent(new Event('focus'));
		await new Promise((resolve) => setTimeout(resolve, 20));
		// ウィンドウフォーカス後のフォーカス先。モーダルが無いので検索欄
		const WINDOW_FOCUS = {
			// フォーカスされた要素 ID
			activeElementId: document.activeElement?.id,
		};

		// 設定モーダル。開いているあいだは検索へフォーカスを移さない
		const SETTINGS_MODAL = document.getElementById('tmsAlModalSettings');
		// 設定を閉じるボタン。モーダル表示中のフォーカス先
		const SETTINGS_CLOSE = document.getElementById('tmsAlBtnSettingsClose');
		SETTINGS_MODAL.hidden = false;
		SETTINGS_CLOSE?.focus();
		window.dispatchEvent(new Event('focus'));
		await new Promise((resolve) => setTimeout(resolve, 20));
		// モーダルを開いたままウィンドウフォーカスしたときのフォーカス先
		const MODAL_WINDOW_FOCUS = {
			// 検索欄へ移らず、閉じるボタンのまま
			activeElementId: document.activeElement?.id,
		};
		SETTINGS_MODAL.hidden = true;

		TMS_AL.ScreenMain.ApplyRunningApps({ appIds: ['a-code'] });
		await TMS_AL.ScreenMain.Render();
		// 再描画後の Visual Studio Code 行。起動中表示が残るか
		const RERENDERED_ROW = document.querySelector('[data-app-id="a-code"]');
		// 再描画後の起動中表示
		const RUNNING = {
			// 起動中クラスが付いているか
			classApplied: RERENDERED_ROW?.classList.contains('tms-al-app-row-running'),
			// 起動中ドットが見えているか。hidden でない
			dotVisible: !RERENDERED_ROW?.querySelector('.tms-al-app-row-running-state')?.hidden,
		};

		// 右クリックで受け取った呼び出し。本番メニューは出さない
		const CONTEXT_EVENTS = [];
		TMS_AL.ScreenMain.OpenAppContextMenu = async (appId, event) => {
			event.preventDefault();
			CONTEXT_EVENTS.push({ appId, defaultPrevented: event.defaultPrevented });
		};
		RERENDERED_ROW?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		// 右クリックがメニューハンドラへ届いたか
		const CONTEXT_MENU = {
			// 受け取った回数。1 のはず
			count: CONTEXT_EVENTS.length,
			// 右クリックしたアプリ ID
			appId: CONTEXT_EVENTS[0]?.appId,
			// 既定のメニューを抑止したか
			defaultPrevented: CONTEXT_EVENTS[0]?.defaultPrevented,
		};

		// 開発グループ。追加ボタンで開閉が変わらないことを見る
		const GROUP_DEV = document.querySelector('[data-group-id="g-dev"]');
		// 連絡グループ。追加ボタンの所属先
		const GROUP_CHAT = document.querySelector('[data-group-id="g-chat"]');
		// 開発グループの追加ボタン
		const ADD_FROM_DEV_BTN = GROUP_DEV?.querySelector('[data-action="add-app"]');
		// 連絡グループの追加ボタン
		const ADD_FROM_CHAT_BTN = GROUP_CHAT?.querySelector('[data-action="add-app"]');
		// クリック前の開発グループの開閉。追加では変わらないはず
		const GROUP_DEV_EXPANDED_BEFORE = GROUP_DEV?.classList.contains('tms-al-group-expanded');
		ADD_FROM_CHAT_BTN?.click();
		// 連絡グループから開いた新規モーダル
		const ADD_FROM_CHAT = {
			// 登録モーダルが見えているか
			modalVisible: !document.getElementById('tmsAlModalEdit')?.hidden,
			// 見出し。新規なので追加
			title: document.getElementById('tmsAlModalEditTitle')?.textContent,
			// 事前選択されたグループ ID
			groupId: document.getElementById('tmsAlEditGroupId')?.value,
		};
		TMS_AL.ScreenModalEdit.Close();
		ADD_FROM_DEV_BTN?.click();
		// 開発グループから開いた新規モーダル。開閉は変えない
		const ADD_FROM_DEV = {
			// 登録モーダルが見えているか
			modalVisible: !document.getElementById('tmsAlModalEdit')?.hidden,
			// 事前選択されたグループ ID
			groupId: document.getElementById('tmsAlEditGroupId')?.value,
			// 追加クリックでグループ開閉が変わったか。変わらないはず
			groupToggled: GROUP_DEV?.classList.contains('tms-al-group-expanded') !== GROUP_DEV_EXPANDED_BEFORE,
		};
		TMS_AL.ScreenModalEdit.Close();
		document.getElementById('tmsAlBtnAdd')?.click();
		// フッターの追加。グループは未指定
		const ADD_FROM_FOOTER = {
			// 登録モーダルが見えているか
			modalVisible: !document.getElementById('tmsAlModalEdit')?.hidden,
			// 見出し。新規なので追加
			title: document.getElementById('tmsAlModalEditTitle')?.textContent,
		};
		TMS_AL.ScreenModalEdit.Close();

		await TMS_AL.Theme.Apply('dark');
		return {
			// 文字単位検索の初期表示
			initial: INITIAL,
			// 検索操作で起動したアプリ ID
			launchIds: SEARCH_LAUNCH_IDS,
			// 管理者起動の最後の呼び出し
			contextAction: CONTEXT_ACTION,
			// 検索プレビューの見た目
			preview: PREVIEW,
			// Escape で検索を消したあと
			cleared: CLEARED,
			// teams 検索の並びと強調
			teamsSearch: TEAMS_SEARCH,
			// 検索欄以外での Escape
			globalCleared: GLOBAL_CLEARED,
			// モーダルが無いときのウィンドウフォーカス
			windowFocus: WINDOW_FOCUS,
			// 設定モーダルを開いたときのウィンドウフォーカス
			modalWindowFocus: MODAL_WINDOW_FOCUS,
			// 再描画後の起動中表示
			running: RUNNING,
			// 右クリックがメニューへ届いたか
			contextMenu: CONTEXT_MENU,
			// 連絡グループからの追加
			addFromChat: ADD_FROM_CHAT,
			// 開発グループからの追加
			addFromDev: ADD_FROM_DEV,
			// フッターからの追加
			addFromFooter: ADD_FROM_FOOTER,
			// ダークテーマのクラスが body に付いたか
			darkTheme: document.body.classList.contains('tms-al-theme-dark'),
		};
	})()`);

		// 期待した表示と操作がすべて揃ったか。一つでも欠けると失敗
		const PASSED =
			RESULT.initial.resultText === '開発：Visual Studio CodeCode.exe' &&
			JSON.stringify(RESULT.initial.lineTexts) === JSON.stringify(['開発：Visual Studio Code', 'Code.exe']) &&
			RESULT.initial.characterHighlights === 3 &&
			RESULT.initial.resultCount === 1 &&
			JSON.stringify(RESULT.launchIds) === JSON.stringify(['a-code', 'a-code']) &&
			RESULT.contextAction.appId === 'a-code' &&
			RESULT.contextAction.runAsAdmin &&
			RESULT.preview.groupExpanded &&
			RESULT.preview.rowHighlighted &&
			RESULT.preview.persistedState === false &&
			RESULT.cleared.inputValue === '' &&
			RESULT.cleared.resultsHidden &&
			!RESULT.cleared.groupExpanded &&
			RESULT.teamsSearch.labels[0] === '連絡：Microsoft Teamsms-teams.exe' &&
			RESULT.teamsSearch.labels[1] === '連絡：ms-teamsms-teams.exe' &&
			RESULT.teamsSearch.labels[2] === '開発：TAME Sort UtilityTameSort.exe' &&
			JSON.stringify(RESULT.teamsSearch.lineTexts[0]) === JSON.stringify(['連絡：Microsoft Teams', 'ms-teams.exe']) &&
			JSON.stringify(RESULT.teamsSearch.lineTexts[1]) === JSON.stringify(['連絡：ms-teams', 'ms-teams.exe']) &&
			JSON.stringify(RESULT.teamsSearch.lineTexts[2]) === JSON.stringify(['開発：TAME Sort Utility', 'TameSort.exe']) &&
			JSON.stringify(RESULT.teamsSearch.partialHighlightCounts) === JSON.stringify([2, 2, 0]) &&
			JSON.stringify(RESULT.teamsSearch.characterHighlightCounts) === JSON.stringify([0, 0, 10]) &&
			RESULT.teamsSearch.hasSeparator &&
			RESULT.teamsSearch.resultCount === 3 &&
			RESULT.globalCleared.inputValue === '' &&
			RESULT.globalCleared.resultsHidden &&
			RESULT.globalCleared.activeElementId === 'tmsAlBtnCollapseAll' &&
			RESULT.windowFocus.activeElementId === 'tmsAlSearchInput' &&
			RESULT.modalWindowFocus.activeElementId === 'tmsAlBtnSettingsClose' &&
			RESULT.running.classApplied &&
			RESULT.running.dotVisible &&
			RESULT.contextMenu.count === 1 &&
			RESULT.contextMenu.appId === 'a-code' &&
			RESULT.contextMenu.defaultPrevented &&
			RESULT.addFromChat.modalVisible &&
			RESULT.addFromChat.title === 'アプリを追加' &&
			RESULT.addFromChat.groupId === 'g-chat' &&
			RESULT.addFromDev.modalVisible &&
			RESULT.addFromDev.groupId === 'g-dev' &&
			!RESULT.addFromDev.groupToggled &&
			RESULT.addFromFooter.modalVisible &&
			RESULT.addFromFooter.title === 'アプリを追加' &&
			RESULT.darkTheme;

		// 期待と違うときは結果 JSON 付きで失敗させる
		if (!PASSED) {
			throw new Error(`UI integration test failed: ${JSON.stringify(RESULT)}`);
		}

		console.log('UI integration tests passed');
		WIN.destroy();
		app.quit();
	})
	.catch((error) => {
		console.error(error);
		app.exit(1);
	});
