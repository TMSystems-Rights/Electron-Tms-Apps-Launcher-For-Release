/**
 * グループ一覧の描画、起動、並び替え、テーマ適用を画面へ接続する
 * 保存データの読み書きは launcherApi に渡し、このファイルは表示中の状態を持つ
 * @file
 */
'use strict';

/** アプリタイトル */
const APP_TITLE = 'TMS-AppsLauncher';

/** 管理者権限時のタイトル接尾辞 */
const ADMINISTRATOR_TITLE_SUFFIX = '（管理者権限）';

/** @type {RegExp} */
const CSS_COLOR_HEX_PATTERN = /^#[0-9a-f]{6}$/iu;

// ----------------------------------------------
// 画面共通の定数
// ----------------------------------------------
Object.assign(TMS_AL.Const, {
	/** テーマクラス: ダーク */
	THEME_CLASS_DARK: 'tms-al-theme-dark',
	/** テーマクラス: ライト */
	THEME_CLASS_LIGHT: 'tms-al-theme-light',
	/** ウィンドウフォーカスクラス */
	WINDOW_FOCUSED_CLASS: 'tms-al-window-focused',
	/** 1ペインあたりの最小幅 */
	PANE_MIN_WIDTH: 360
});

// ----------------------------------------------
// 画面共通の関数
// ----------------------------------------------
Object.assign(TMS_AL.ComFnc, {
	/**
	 * launcherApi が利用可能か判定する
	 * @returns {boolean} 利用可能なら true
	 */
	IsApiAvailable: function () {
		return typeof window.launcherApi !== 'undefined';
	},

	/**
	 * エラーをログ出力する
	 * @param {string} message メッセージ
	 * @param {Record<string, unknown>} [context] コンテキスト
	 */
	LogError: function (message, context) {
		// launcherApi があるときだけファイルへ書く。無いときはコンソールだけ
		if (TMS_AL.ComFnc.IsApiAvailable()) {
			window.launcherApi.WriteLog('ERROR', message, context);
		}

		console.error(`${TMS_AL_COMMON.Const.LOG_PREFIX} ${message}`, context);
	}
});

// ----------------------------------------------
// テーマ
// ----------------------------------------------
Object.assign(TMS_AL.Theme, {
	/**
	 * CSS に渡せる色か判定する
	 * @param {string} color 色
	 * @returns {boolean} 有効なら true
	 */
	IsValidCssColor: function (color) {
		return CSS_COLOR_HEX_PATTERN.test(color ?? '');
	},

	/**
	 * テーマを body に反映する
	 * @param {'system' | 'dark' | 'light'} appearance 外観設定
	 * @returns {Promise<void>}
	 */
	Apply: async function (appearance) {
		// テーマクラスを付ける body。画面は一つ
		const BODY = document.body;

		BODY.classList.remove(TMS_AL.Const.THEME_CLASS_DARK);
		BODY.classList.remove(TMS_AL.Const.THEME_CLASS_LIGHT);

		// ダーク指定のときはダーククラスだけ付けて、OS の色は見ない
		if (appearance === 'dark') {
			BODY.classList.add(TMS_AL.Const.THEME_CLASS_DARK);
			return;
		}

		// ライト指定のときはライトクラスだけ付ける
		if (appearance === 'light') {
			BODY.classList.add(TMS_AL.Const.THEME_CLASS_LIGHT);
			return;
		}

		// OS がダークなら true。system 以外はここまで来ない
		const IS_DARK = await window.launcherApi.ShouldUseDarkColors();

		// OS がダークのときだけダーククラスを付ける。ライトの OS ではクラス無し
		if (IS_DARK) {
			BODY.classList.add(TMS_AL.Const.THEME_CLASS_DARK);
		}

		await TMS_AL.Theme.ApplyWindowChrome();
	},

	/**
	 * Windows のタイトルバー色をヘッダへ反映する
	 * @returns {Promise<void>}
	 */
	ApplyWindowChrome: async function () {
		// OS のタイトルバー色。取れないときは null で、カスタムプロパティは変えない
		const COLORS = await window.launcherApi.GetWindowChromeColors();
		// カスタムプロパティを書く body。無いときは反映できない
		const BODY   = document.body;

		// 色か body が無いと反映できない。どちらか欠けると何もしない
		if (!COLORS || !BODY) {
			return;
		}

		// CSS カスタムプロパティと、OS から受け取った色。無効な色は後で捨てる
		const COLOR_MAP = {
			// アクティブ時のタイトルバー背景。CSS 色として無効なら適用しない
			'--tms-al-titlebar-active-bg': COLORS.activeBackground,
			// アクティブ時の文字色
			'--tms-al-titlebar-active-text': COLORS.activeText,
			// 非アクティブ時のタイトルバー背景
			'--tms-al-titlebar-inactive-bg': COLORS.inactiveBackground,
			// 非アクティブ時の文字色
			'--tms-al-titlebar-inactive-text': COLORS.inactiveText
		};

		Object.entries(COLOR_MAP).forEach(([property, color]) => {
			// CSS の色として使えるときだけカスタムプロパティへ書く
			if (TMS_AL.Theme.IsValidCssColor(color)) {
				BODY.style.setProperty(property, color);
			}
		});
	},

	/**
	 * ウィンドウフォーカス状態を body に反映する
	 * @param {boolean} focused フォーカス中なら true
	 */
	SetWindowFocus: function (focused) {
		document.documentElement.classList.toggle(TMS_AL.Const.WINDOW_FOCUSED_CLASS, focused);
		document.body.classList.toggle(TMS_AL.Const.WINDOW_FOCUSED_CLASS, focused);
	},

	/**
	 * ウィンドウフォーカス状態イベントを登録する
	 */
	BindWindowFocusEvents: function () {
		TMS_AL.Theme.SetWindowFocus(document.hasFocus());

		window.addEventListener('focus', () => {
			TMS_AL.Theme.SetWindowFocus(true);
		});
		window.addEventListener('blur', () => {
			TMS_AL.Theme.SetWindowFocus(false);
		});
		window.launcherApi.OnWindowFocusChanged((focused) => {
			TMS_AL.Theme.SetWindowFocus(focused);
		});
	}
});

/** ドラッグ並べ替え（SortableJS 非依存・Electron 向け） */
// ----------------------------------------------
// 行とグループのドラッグ
// ----------------------------------------------
Object.assign(TMS_AL.RowDrag, {
	/** @type {{ type: 'app' | 'group'; element: HTMLElement; handle: HTMLElement; pointerId: number; startX: number; startY: number; moved: boolean } | null} */
	_state: null,

	/** @type {boolean} */
	_suppressClick: false,

	/** @type {boolean} */
	_bound: false,

	/** @type {number} */
	_DRAG_THRESHOLD: 4,

	/** 並べ替え境界のヒステリシス帯（要素高さに対する比率） */
	_HYSTERESIS_RATIO: 0.3,

	/**
	 * ドラッグイベントを登録する
	 */
	Bind: function () {
		// すでに登録済みなら二重にリスナーを足さない
		if (TMS_AL.RowDrag._bound) {
			return;
		}

		TMS_AL.RowDrag._bound = true;
		// キャプチャ段階で受ける。行のクリックより先にドラッグ開始を判定する
		const OPTS            = {
			// バブリング前に処理する。子要素の既定動作より先
			capture: true
		};

		document.addEventListener('pointerdown', TMS_AL.RowDrag._onPointerDown, OPTS);
		document.addEventListener('pointermove', TMS_AL.RowDrag._onPointerMove, OPTS);
		document.addEventListener('pointerup', TMS_AL.RowDrag._onPointerUp, OPTS);
		document.addEventListener('pointercancel', TMS_AL.RowDrag._onPointerUp, OPTS);
	},

	/**
	 * ドラッグ直後の click を抑止する
	 * @returns {boolean} 抑止した場合 true
	 */
	ConsumeClick: function () {
		// ドラッグ直後の click を潰すフラグが無いときは、通常のクリックとして通す
		if (!TMS_AL.RowDrag._suppressClick) {
			return false;
		}

		TMS_AL.RowDrag._suppressClick = false;

		return true;
	},

	/**
	 * @param {PointerEvent} event ポインターイベント
	 */
	_onPointerDown: function (event) {
		// 左ボタン以外、または対象が要素でないときはドラッグを始めない。どちらか一方で足りる
		if (event.button !== 0 || !(event.target instanceof Element)) {
			return;
		}

		// アプリ行のドラッグハンドル。グループ用ハンドルとは別に見る
		const APP_HANDLE = event.target.closest('.tms-al-app-row-drag');

		// アプリ行のハンドル上なら、その行のドラッグを開始してグループ側は見ない
		if (APP_HANDLE instanceof HTMLElement) {
			// 動かすアプリ行。ハンドルが行の外なら開始しない
			const ROW = APP_HANDLE.closest('.tms-al-app-row');

			// 行要素があるときだけポインタを捕捉してドラッグ状態を作る
			if (ROW instanceof HTMLElement) {
				event.preventDefault();
				APP_HANDLE.setPointerCapture(event.pointerId);
				TMS_AL.RowDrag._state = {
					// ドラッグ対象はアプリ行
					type: 'app',
					// 移動する行要素
					element: ROW,
					// ポインタを捕捉するハンドル
					handle: APP_HANDLE,
					// この操作のポインタ。別ポインタの move は無視する
					pointerId: event.pointerId,
					// 押し始めたビューポート X。単位は px。閾値判定の起点
					startX: event.clientX,
					// 押し始めたビューポート Y。単位は px
					startY: event.clientY,
					// まだ閾値を超えていない。超えたあとだけ並べ替えと click 抑止をする
					moved: false
				};
				document.body.classList.add('tms-al-body-dragging');
			}

			return;
		}

		// グループのドラッグハンドル。アプリ行ハンドルではなかったときだけ見る
		const GROUP_HANDLE = event.target.closest('.tms-al-group-drag-handle');

		// グループハンドルでなければドラッグしない
		if (!(GROUP_HANDLE instanceof HTMLElement)) {
			return;
		}

		// 動かすグループ要素。ハンドルがグループの外なら開始しない
		const GROUP = GROUP_HANDLE.closest('.tms-al-group');

		// グループ要素でない、または未分類の固定グループならドラッグしない。どちらか一方で足りる
		if (!(GROUP instanceof HTMLElement) || GROUP.classList.contains('tms-al-group-fixed')) {
			return;
		}

		event.preventDefault();
		GROUP_HANDLE.setPointerCapture(event.pointerId);
		TMS_AL.RowDrag._state = {
			// ドラッグ対象はグループ
			type: 'group',
			// 移動するグループ要素
			element: GROUP,
			// ポインタを捕捉するハンドル
			handle: GROUP_HANDLE,
			// この操作のポインタ。別ポインタの move は無視する
			pointerId: event.pointerId,
			// 押し始めたビューポート X。単位は px
			startX: event.clientX,
			// 押し始めたビューポート Y。単位は px
			startY: event.clientY,
			// まだ閾値を超えていない
			moved: false
		};
		document.body.classList.add('tms-al-body-dragging');
	},

	/**
	 * @param {PointerEvent} event ポインターイベント
	 */
	_onPointerMove: function (event) {
		// 進行中のドラッグ。無いときは移動しない
		const STATE = TMS_AL.RowDrag._state;

		// ドラッグ中でない、または別ポインタの移動なら無視する。どちらか一方で足りる
		if (!STATE || event.pointerId !== STATE.pointerId) {
			return;
		}

		// まだ閾値を超えていない移動は、並べ替えを始めずに距離だけ見る
		if (!STATE.moved) {
			// 押し始めからの横移動量。単位は px
			const DX = Math.abs(event.clientX - STATE.startX);
			// 押し始めからの縦移動量。単位は px
			const DY = Math.abs(event.clientY - STATE.startY);

			// 横も縦も閾値未満のときはまだクリックの可能性があるので並べ替えない。どちらも未満のときだけ入る
			if (DX < TMS_AL.RowDrag._DRAG_THRESHOLD && DY < TMS_AL.RowDrag._DRAG_THRESHOLD) {
				return;
			}

			STATE.moved = true;
			STATE.element.classList.add(STATE.type === 'app' ? 'tms-al-app-row-dragging' : 'tms-al-group-dragging');
		}

		// アプリ行のドラッグは行の移動だけ行い、グループ移動へは進まない
		if (STATE.type === 'app') {
			TMS_AL.RowDrag._moveAppRow(STATE.element, event.clientX, event.clientY);
			return;
		}

		TMS_AL.RowDrag._moveGroup(STATE.element, event.clientX, event.clientY);
	},

	/**
	 * 座標下の要素からドラッグ対象を除外して closest する
	 * @param {number} clientX X 座標
	 * @param {number} clientY Y 座標
	 * @param {HTMLElement} dragging ドラッグ中要素
	 * @param {string} selector closest セレクタ
	 * @returns {HTMLElement | null} ヒット要素
	 */
	_elementFromPoint: function (clientX, clientY, dragging, selector) {
		// 座標の下にある要素。手前から奥へ見る
		for (const EL of document.elementsFromPoint(clientX, clientY)) {
			// 要素でないヒットは closest できない
			if (!(EL instanceof Element)) {
				continue;
			}

			// ドラッグ中の要素そのもの、またはその子孫はドロップ先にしない。どちらか一方で飛ばす
			if (dragging === EL || dragging.contains(EL)) {
				continue;
			}

			// selector に一致する祖先。無いときは次のヒットを見る
			const MATCH = EL.closest(selector);

			// 一致が要素であり、かつドラッグ中の要素の中に無いときだけそれを返す。どちらか欠けると次を見る
			if (MATCH instanceof HTMLElement && !dragging.contains(MATCH)) {
				return MATCH;
			}
		}

		return null;
	},

	/**
	 * リスト内でドラッグ要素を配置する（境界プルプル防止）
	 * @param {HTMLElement} listEl 親リスト
	 * @param {HTMLElement} item ドラッグ要素
	 * @param {number} clientY Y 座標
	 * @param {string} itemSelector 行セレクタ
	 */
	_placeInList: function (listEl, item, clientY, itemSelector) {
		// 同じリスト内の、動かしている要素以外の行。空なら末尾へ足すだけ
		const PEERS = [...listEl.children].filter((el) => el instanceof HTMLElement && el.matches(itemSelector) && el !== item);

		// 比較相手が無いときは、まだそのリストに無ければ末尾へ入れる
		if (PEERS.length === 0) {
			// すでにそのリストの子なら動かす必要が無い
			if (item.parentElement !== listEl) {
				listEl.appendChild(item);
			}

			return;
		}

		/** @type {HTMLElement | null} */
		let insertBeforeRef = null;

		// 挿入位置の基準にする行。上から境界を見て、最初に入った帯で決める
		for (const PEER of PEERS) {
			// 相手行の矩形。単位はビューポート px
			const RECT  = PEER.getBoundingClientRect();
			// 中央より上のヒステリシス境界。単位は px。この上なら相手の前へ入れる
			const UPPER = RECT.top + RECT.height * (0.5 - TMS_AL.RowDrag._HYSTERESIS_RATIO / 2);
			// 中央より下のヒステリシス境界。単位は px。帯の中は隣り同士を動かさない
			const LOWER = RECT.top + RECT.height * (0.5 + TMS_AL.RowDrag._HYSTERESIS_RATIO / 2);

			// 上側の境界よりポインタが上なら、この行の前に入れる
			if (clientY < UPPER) {
				insertBeforeRef = PEER;
				break;
			}

			// ヒステリシス帯の中では、すでに隣なら入れ替えない
			if (clientY <= LOWER) {
				// すでにこの行の直前か直後にいるときは位置を変えない。どちらか一方で足りる
				if (item.nextElementSibling === PEER || PEER.nextElementSibling === item) {
					return;
				}

				insertBeforeRef = clientY < RECT.top + RECT.height / 2 ? PEER : PEER.nextElementSibling;
				break;
			}

			insertBeforeRef = PEER.nextElementSibling instanceof HTMLElement ? PEER.nextElementSibling : null;
		}

		// すでにその位置にいるときは DOM を動かさない
		if (item.nextElementSibling === insertBeforeRef) {
			return;
		}

		// 末尾指定であり、かつすでにそのリストの末尾なら動かさない。どちらか欠けると挿入する
		if (insertBeforeRef === null && item.parentElement === listEl && item.nextElementSibling === null) {
			return;
		}

		// 別リストから来た要素は、そのリストへ移してから位置を決める
		if (item.parentElement !== listEl) {
			listEl.insertBefore(item, insertBeforeRef);
			return;
		}

		listEl.insertBefore(item, insertBeforeRef);
	},

	/**
	 * @param {HTMLElement} row アプリ行
	 * @param {number} clientX X 座標
	 * @param {number} clientY Y 座標
	 */
	_moveAppRow: function (row, clientX, clientY) {
		// ポインタ下のアプリ一覧。ドラッグ中の行自身は除外する
		const TARGET_LIST = TMS_AL.RowDrag._elementFromPoint(clientX, clientY, row, '.tms-al-group-apps');

		// アプリ一覧の上に無いときは行を動かさない
		if (!(TARGET_LIST instanceof HTMLElement)) {
			return;
		}

		// その一覧のグループ。閉じていればドロップできない
		const GROUP = TARGET_LIST.closest('.tms-al-group');

		// グループ要素でない、または開いていないときは行を入れない。どちらか一方で足りる
		if (!(GROUP instanceof HTMLElement) || !GROUP.classList.contains('tms-al-group-expanded')) {
			return;
		}

		TMS_AL.RowDrag._placeInList(TARGET_LIST, row, clientY, '.tms-al-app-row');
	},

	/**
	 * @param {HTMLElement} group グループ
	 * @param {number} clientX X 座標
	 * @param {number} clientY Y 座標
	 */
	_moveGroup: function (group, clientX, clientY) {
		// ポインタ下のグループ一覧。ドラッグ中のグループ自身は除外する
		const TARGET_LIST = TMS_AL.RowDrag._elementFromPoint(clientX, clientY, group, '.tms-al-group-list');

		// グループ一覧の上に無いときは動かさない
		if (!(TARGET_LIST instanceof HTMLElement)) {
			return;
		}

		TMS_AL.RowDrag._placeInList(TARGET_LIST, group, clientY, '.tms-al-group:not(.tms-al-group-fixed)');
	},

	/**
	 * @param {PointerEvent} event ポインターイベント
	 * @returns {Promise<void>}
	 */
	_onPointerUp: async function (event) {
		// 終了するドラッグ。無いときは後処理しない
		const STATE = TMS_AL.RowDrag._state;

		// ドラッグ中でない、または別ポインタの離上なら無視する。どちらか一方で足りる
		if (!STATE || event.pointerId !== STATE.pointerId) {
			return;
		}

		// このハンドルがポインタを掴んでいるときだけ解放する。掴んでいないと release が失敗する
		if (STATE.handle.hasPointerCapture(event.pointerId)) {
			STATE.handle.releasePointerCapture(event.pointerId);
		}

		TMS_AL.RowDrag._state = null;
		document.body.classList.remove('tms-al-body-dragging');
		STATE.element.classList.remove('tms-al-app-row-dragging', 'tms-al-group-dragging');

		// 閾値を超えていないときはクリックとして残し、順序は保存しない
		if (!STATE.moved) {
			return;
		}

		event.preventDefault();
		TMS_AL.RowDrag._suppressClick = true;

		try {
			await TMS_AL.ScreenMain.RecalculateOrdersFromDom();
		} catch (error) {
			TMS_AL.ComFnc.LogError('Failed to save row order after drag', {
				// 保存失敗のメッセージ。Error 以外は文字列化する
				error: error instanceof Error ? error.message : String(error)
			});
		}
	}
});

// ----------------------------------------------
// メイン画面
// ----------------------------------------------
Object.assign(TMS_AL.ScreenMain, {
	/** @type {import('../../main/types').LauncherData | null} */
	_data: null,

	/** @type {Record<string, boolean>} */
	_groupExpanded: {},

	/** @type {ReturnType<typeof setTimeout> | null} */
	_saveTimer: null,

	/** @type {number | null} */
	_lastActivePaneCount: null,

	/** @type {Set<string>} */
	_runningAppIds: new Set(),

	/** @type {({ appId: string; groupId: string; groupName: string; appName: string; path: string; pathFileName: string; label: string }|{ type: 'separator' })[]} */
	_searchResults: [],

	/** @type {number} */
	_searchSelectedIndex: -1,

	/** @type {string | null} */
	_searchPreviewAppId: null,

	/** @type {string | null} */
	_searchPreviewGroupId: null,

	/** @type {ReturnType<typeof setTimeout> | null} */
	_resizeTimer: null,

	/** @type {string} */
	_lastUpdateErrorMessage: '',

	/** @type {number} */
	_lastUpdateErrorAt: 0,

	/**
	 * アプリタイトル表示を更新する
	 * @param {boolean} isAdministrator 管理者権限なら true
	 */
	UpdateTitle: function (isAdministrator) {
		// 見出し要素。無いときは document.title だけ更新する
		const TITLE_EL = document.getElementById('tmsAlTitle');
		// 表示するタイトル。管理者のときだけ接尾辞を付ける
		const TITLE    = isAdministrator ? `${APP_TITLE}${ADMINISTRATOR_TITLE_SUFFIX}` : APP_TITLE;

		document.title = TITLE;

		// 見出し要素があるときだけ画面上の文字とツールチップを合わせる
		if (TITLE_EL) {
			TITLE_EL.textContent = TITLE;
			TITLE_EL.title       = TITLE;
		}
	},

	/**
	 * 自動更新の状態通知を処理する
	 * @param {import('../../main/types').UpdateStatusPayload} payload 通知内容
	 */
	HandleUpdateStatus: function (payload) {
		// 新しい版が見つかった通知
		if (payload.type === 'available') {
			// ポータブル版は自動ダウンロードせず、公式ページからの ZIP 取得を案内する
			if (payload.mode === 'portable') {
				TMS_AL_COMMON.Ui.ShowToast(`新しいバージョン v${payload.version} があります。公式ページからポータブル ZIP 版をダウンロードしてください。`, 'info');
				return;
			}

			TMS_AL_COMMON.Ui.ShowToast(`新しいバージョン v${payload.version} をダウンロードしています…`, 'info');
			return;
		}

		// 失敗以外の通知はここでは出さない
		if (payload.type !== 'error') {
			return;
		}

		// この通知を受けた時刻。単位はミリ秒。直近の同一エラーを潰す基準
		const NOW = Date.now();

		// 直前と同じ文言であり、かつ 5 秒未満の再送ならトーストを重ねない。どちらか欠けると表示する
		if (payload.message === TMS_AL.ScreenMain._lastUpdateErrorMessage && NOW - TMS_AL.ScreenMain._lastUpdateErrorAt < 5000) {
			return;
		}

		TMS_AL.ScreenMain._lastUpdateErrorMessage = payload.message;
		TMS_AL.ScreenMain._lastUpdateErrorAt      = NOW;
		TMS_AL_COMMON.Ui.ShowToast(payload.message, 'error');
	},

	/**
	 * 設定上のペイン数を取得する
	 * @returns {1 | 2 | 3} ペイン数
	 */
	GetConfiguredPaneCount: function () {
		// 設定上のペイン数。データ未読込や未設定は 1
		const COUNT = TMS_AL.ScreenMain._data?.settings.paneCount ?? 1;

		return COUNT === 2 || COUNT === 3 ? COUNT : 1;
	},

	/**
	 * 現在のビューポートで有効なペイン数を取得する
	 * @returns {1 | 2 | 3} ペイン数
	 */
	GetActivePaneCount: function () {
		// 設定上のペイン数。1、2、3 のいずれか
		const CONFIGURED   = TMS_AL.ScreenMain.GetConfiguredPaneCount();
		// ウィンドウ幅に入るペイン数。最小幅で割った整数。1 未満にはしない
		const MAX_BY_WIDTH = Math.max(1, Math.floor(window.innerWidth / TMS_AL.Const.PANE_MIN_WIDTH));

		return /** @type {1 | 2 | 3} */ (Math.min(CONFIGURED, MAX_BY_WIDTH));
	},

	/**
	 * 複数ペイン表示が有効か判定する
	 * @returns {boolean} 有効なら true
	 */
	IsMultiPaneActive: function () {
		return TMS_AL.ScreenMain.GetActivePaneCount() > 1;
	},

	/**
	 * ペイン要素IDを取得する
	 * @param {'left' | 'center' | 'right'} pane ペイン
	 * @returns {string} 要素ID
	 */
	GetPaneElementId: function (pane) {
		// 中央ペインは専用の要素 ID。左と右は下で分ける
		if (pane === 'center') {
			return 'tmsAlGroupListCenter';
		}

		return pane === 'right' ? 'tmsAlGroupListRight' : 'tmsAlGroupListLeft';
	},

	/**
	 * 有効なペイン名一覧を取得する
	 * @returns {Array<'left' | 'center' | 'right'>} ペイン名配列
	 */
	GetActivePaneNames: function () {
		// いま有効なペイン数。幅が足りないと設定より少なくなる
		const ACTIVE_COUNT = TMS_AL.ScreenMain.GetActivePaneCount();

		// 3 ペイン以上のとき左、中央、右を使う
		if (ACTIVE_COUNT >= 3) {
			return ['left', 'center', 'right'];
		}

		// 2 ペインのときは中央を飛ばして左と右
		if (ACTIVE_COUNT === 2) {
			return ['left', 'right'];
		}

		return ['left'];
	},

	/**
	 * グループの表示ペインを取得する
	 * @param {import('../../main/types').LauncherGroup} group グループ
	 * @returns {'left' | 'center' | 'right'} ペイン
	 */
	GetGroupTargetPane: function (group) {
		// 表示中の保存データ。未読込ならすべて左へ寄せる
		const DATA = TMS_AL.ScreenMain._data;

		// 保存データが無いときは左ペイン
		if (!DATA) {
			return 'left';
		}

		// 未分類は専用の設定ペイン。未設定は左
		if (group.isUncategorized) {
			return DATA.settings.uncategorizedPane ?? 'left';
		}

		return group.pane ?? 'left';
	},

	/**
	 * 描画対象のグループリスト要素を取得する
	 * @returns {HTMLElement[]} リスト要素配列
	 */
	GetActiveGroupListElements: function () {
		// 描画に使うリスト要素。DOM に無いペインは入れない
		const LISTS = [];

		// 有効なペイン名。幅が足りないペインは含まない
		for (const PANE of TMS_AL.ScreenMain.GetActivePaneNames()) {
			// そのペインのリスト要素。無いときは描画対象から外す
			const EL = document.getElementById(TMS_AL.ScreenMain.GetPaneElementId(PANE));

			// 要素があるときだけ返す
			if (EL) {
				LISTS.push(EL);
			}
		}

		return LISTS;
	},

	/**
	 * ペインコンテナのレイアウトクラスを更新する
	 */
	UpdatePaneLayout: function () {
		// ペインを並べるコンテナ。無いときはクラスを切り替えられない
		const CONTAINER    = document.getElementById('tmsAlPaneContainer');
		// 左ペインのリスト。1 ペインのときもこれを使う
		const LEFT_EL      = document.getElementById('tmsAlGroupListLeft');
		// 中央ペイン。3 ペイン未満では隠す
		const CENTER_EL    = document.getElementById('tmsAlGroupListCenter');
		// 右ペイン。2 ペイン未満では隠す
		const RIGHT_EL     = document.getElementById('tmsAlGroupListRight');
		// 幅を考慮した有効ペイン数
		const ACTIVE_COUNT = TMS_AL.ScreenMain.GetActivePaneCount();
		// 支援技術へ出すペイン名。1 ペインのときはラベルを外す
		const PANE_LABELS  = {
			// 左ペインのアクセシブル名
			left: '左ペイン',
			// 中央ペインのアクセシブル名
			center: '中央ペイン',
			// 右ペインのアクセシブル名
			right: '右ペイン'
		};

		// コンテナがあるときだけ、複数ペインか単一ペインかのクラスを切り替える
		if (CONTAINER) {
			CONTAINER.classList.toggle('tms-al-pane-container-multi', ACTIVE_COUNT > 1);
			CONTAINER.classList.toggle('tms-al-pane-container-single', ACTIVE_COUNT === 1);
		}

		// 左ペインがあるときだけ表示とラベルを更新する。左は常に表示する
		if (LEFT_EL) {
			LEFT_EL.hidden = false;

			// 1 ペインのときはペイン名を読み上げない
			if (ACTIVE_COUNT === 1) {
				LEFT_EL.removeAttribute('aria-label');
			} else {
				LEFT_EL.setAttribute('aria-label', PANE_LABELS.left);
			}
		}

		// 中央ペインがあるときだけ、3 ペイン未満では隠す
		if (CENTER_EL) {
			CENTER_EL.hidden = ACTIVE_COUNT < 3;

			// 3 ペイン以上のときだけ中央のラベルを付ける
			if (ACTIVE_COUNT >= 3) {
				CENTER_EL.setAttribute('aria-label', PANE_LABELS.center);
			} else {
				CENTER_EL.removeAttribute('aria-label');
			}
		}

		// 右ペインがあるときだけ、2 ペイン未満では隠す
		if (RIGHT_EL) {
			RIGHT_EL.hidden = ACTIVE_COUNT < 2;

			// 2 ペイン以上のときだけ右のラベルを付ける
			if (ACTIVE_COUNT >= 2) {
				RIGHT_EL.setAttribute('aria-label', PANE_LABELS.right);
			} else {
				RIGHT_EL.removeAttribute('aria-label');
			}
		}
	},

	/**
	 * ソート済みグループ一覧
	 * @returns {import('../../main/types').LauncherGroup[]} グループ配列
	 */
	GetSortedGroups: function () {
		// 保存データが無いときはグループを返さない
		if (!TMS_AL.ScreenMain._data) {
			return [];
		}

		return [...TMS_AL.ScreenMain._data.groups].sort((a, b) => a.order - b.order);
	},

	/**
	 * 所属グループプルダウン用の並び順（未分類を先頭、他は左ペイン→右ペインの表示順）
	 * @returns {import('../../main/types').LauncherGroup[]} グループ配列
	 */
	GetGroupsForDropdown: function () {
		// 表示中の保存データ。未読込なら選択肢は空
		const DATA = TMS_AL.ScreenMain._data;

		// 保存データが無いときは空配列
		if (!DATA) {
			return [];
		}

		// 未分類グループ。先頭に置く。無いときはその他だけ返す
		const UNCATEGORIZED = TMS_AL.ScreenMain.FindUncategorizedGroup();
		// 未分類以外。ペインと order で並べる
		const OTHERS        = DATA.groups.filter((group) => !group.isUncategorized);

		/**
		 * @param {import('../../main/types').LauncherGroup} a
		 * @param {import('../../main/types').LauncherGroup} b
		 * @returns {number}
		 */
		/**
		 * @param {import('../../main/types').LauncherGroup} a
		 * @param {import('../../main/types').LauncherGroup} b
		 * @returns {number}
		 */
		const COMPARE_BY_ORDER = (a, b) => a.order - b.order;

		// プルダウンに出す未分類以外。複数ペインと単一ペインで並べ方が変わる
		let orderedOthers;

		// 複数ペインのときは、画面に出ている左・中央・右の順で並べる
		if (TMS_AL.ScreenMain.IsMultiPaneActive()) {
			// 左ペインのグループ。order 昇順
			const LEFT_GROUPS   = OTHERS.filter((group) => TMS_AL.ScreenMain.GetGroupTargetPane(group) === 'left').sort(COMPARE_BY_ORDER);
			// 中央ペインのグループ。order 昇順
			const CENTER_GROUPS = OTHERS.filter((group) => TMS_AL.ScreenMain.GetGroupTargetPane(group) === 'center').sort(COMPARE_BY_ORDER);
			// 右ペインのグループ。order 昇順
			const RIGHT_GROUPS  = OTHERS.filter((group) => TMS_AL.ScreenMain.GetGroupTargetPane(group) === 'right').sort(COMPARE_BY_ORDER);

			orderedOthers = [...LEFT_GROUPS, ...CENTER_GROUPS, ...RIGHT_GROUPS];
		} else {
			// 単一ペインでも、設定上のペイン順を先に見る
			const PANE_ORDER = {
				// 左を最先頭にする並び値
				left: 0,
				// 中央は左の次
				center: 1,
				// 右は最後
				right: 2
			};

			orderedOthers = [...OTHERS].sort((a, b) => {
				// 比較元のペイン。未設定は左
				const PANE_A = a.pane ?? 'left';
				// 比較先のペイン。未設定は左
				const PANE_B = b.pane ?? 'left';

				// ペインが違うときはペイン順を優先する
				if (PANE_A !== PANE_B) {
					return PANE_ORDER[PANE_A] - PANE_ORDER[PANE_B];
				}

				return COMPARE_BY_ORDER(a, b);
			});
		}

		// 未分類があるときだけ先頭に置く
		if (UNCATEGORIZED) {
			return [UNCATEGORIZED, ...orderedOthers];
		}

		return orderedOthers;
	},

	/**
	 * 未分類グループを取得する
	 * @returns {import('../../main/types').LauncherGroup | undefined} 未分類グループ
	 */
	FindUncategorizedGroup: function () {
		return TMS_AL.ScreenMain._data?.groups.find((g) => g.isUncategorized);
	},

	/**
	 * グループ内アプリを order 昇順で取得
	 * @param {string} groupId グループID
	 * @returns {import('../../main/types').LauncherApp[]} アプリ配列
	 */
	GetAppsForGroup: function (groupId) {
		// 保存データが無いときはアプリを返さない
		if (!TMS_AL.ScreenMain._data) {
			return [];
		}

		return TMS_AL.ScreenMain._data.apps.filter((app) => app.groupId === groupId).sort((a, b) => a.order - b.order);
	},

	/**
	 * グループ開閉状態をデータへ同期する
	 */
	SyncGroupExpandedStatesToData: function () {
		// 表示中の保存データ。未読込なら開閉状態を書き戻せない
		const DATA = TMS_AL.ScreenMain._data;

		// 保存データが無いときは何もしない
		if (!DATA) {
			return;
		}

		DATA.settings.groupExpandedStates = { ...TMS_AL.ScreenMain._groupExpanded };
	},

	/**
	 * グループ開閉状態を保存する
	 * @param {boolean} [immediate=false] 即時保存
	 * @returns {Promise<void>}
	 */
	PersistGroupExpandedStates: async function (immediate) {
		TMS_AL.ScreenMain.SyncGroupExpandedStatesToData();
		await TMS_AL.ScreenMain.SaveData(immediate);
	},

	/**
	 * グループ開閉状態を初期化する
	 * @param {{ clearSaved?: boolean }} [options] オプション
	 */
	InitGroupExpandedState: function (options) {
		// 表示中の保存データ。未読込なら開閉マップは空のまま
		const DATA              = TMS_AL.ScreenMain._data;
		// 保存済み開閉を捨てるか。true のとき初期値だけで作り直す
		const CLEAR_SAVED       = options?.clearSaved === true;
		// 保存済みの開閉マップ。未設定は undefined
		const SAVED             = DATA?.settings.groupExpandedStates;
		// 捨てる指定でなく、かつ保存マップに 1 件以上あるときだけ保存値を使う。どちらか欠けると初期値
		const HAS_SAVED         = !CLEAR_SAVED && SAVED && Object.keys(SAVED).length > 0;
		// 初期値がすべて展開か。保存値が無いグループはこれに従う
		const FALLBACK_EXPANDED = DATA?.settings.toggleInitialState === 'expandAll';

		TMS_AL.ScreenMain._groupExpanded = {};

		// 保存データが無いときは空マップのまま終わる
		if (!DATA) {
			return;
		}

		// 保存データ上のグループ。画面に無いグループの開閉は作らない
		for (const GROUP of DATA.groups) {
			// 保存マップがあり、かつこのグループ ID のキーがあるときだけ保存値を使う。どちらか欠けると下の分岐
			if (HAS_SAVED && Object.prototype.hasOwnProperty.call(SAVED, GROUP.id)) {
				TMS_AL.ScreenMain._groupExpanded[GROUP.id] = SAVED[GROUP.id];
				// 保存マップはあるが、このグループのキーが無いときは開いた扱いにする
			} else if (HAS_SAVED) {
				TMS_AL.ScreenMain._groupExpanded[GROUP.id] = true;
			} else {
				TMS_AL.ScreenMain._groupExpanded[GROUP.id] = FALLBACK_EXPANDED;
			}
		}
	},

	/**
	 * データを保存する（300ms デバウンス）
	 * @param {boolean} [immediate=false] 即時保存
	 * @returns {Promise<boolean>} 成功時 true
	 */
	SaveData: async function (immediate) {
		// 保存データが無いときは保存しない
		if (!TMS_AL.ScreenMain._data) {
			return false;
		}

		// 待機中の保存があるときだけ取り消す。即時保存でもデバウンスを潰す
		if (TMS_AL.ScreenMain._saveTimer) {
			clearTimeout(TMS_AL.ScreenMain._saveTimer);
			TMS_AL.ScreenMain._saveTimer = null;
		}

		/**
		 *
		 */
		const DO_SAVE = async () => {
			// 保存 API の結果。失敗時は error に理由が入る
			const RESULT = await window.launcherApi.SaveData(TMS_AL.ScreenMain._data);

			// 保存できなかったときは理由を出して false
			if (!RESULT.success) {
				TMS_AL_COMMON.Ui.ShowToast(`保存に失敗しました: ${RESULT.error ?? ''}`, 'error');
				return false;
			}

			return true;
		};

		// 即時指定のときは待たずに保存する
		if (immediate) {
			return DO_SAVE();
		}

		return new Promise((resolve) => {
			TMS_AL.ScreenMain._saveTimer = setTimeout(async () => {
				resolve(await DO_SAVE());
			}, 300);
		});
	},

	/**
	 * 起動中アプリ状態をDOMへ反映する
	 * @param {import('../../main/types').RunningAppsPayload} payload 起動中ID
	 */
	ApplyRunningApps: function (payload) {
		// 起動中アプリ ID。配列でない、または文字列以外は捨てる
		const APP_IDS = Array.isArray(payload?.appIds) ? payload.appIds.filter((id) => typeof id === 'string') : [];

		TMS_AL.ScreenMain._runningAppIds = new Set(APP_IDS);

		document.querySelectorAll('.tms-al-app-row').forEach((rowEl) => {
			// 行のアプリ ID。属性が無いときは空文字で、起動中には一致しない
			const APP_ID   = rowEl.getAttribute('data-app-id') ?? '';
			// その ID が起動中か
			const RUNNING  = TMS_AL.ScreenMain._runningAppIds.has(APP_ID);
			// 起動中ドット。無い行はクラスだけ切り替える
			const STATE_EL = rowEl.querySelector('.tms-al-app-row-running-state');

			rowEl.classList.toggle('tms-al-app-row-running', RUNNING);

			// ドット要素があるときだけ、起動中でなければ隠す
			if (STATE_EL instanceof HTMLElement) {
				STATE_EL.hidden = !RUNNING;
			}
		});
	},

	/**
	 * 現在のDOM表示順で検索結果を構築する
	 * @param {string} query 検索文字列
	 * @returns {({ appId: string; groupId: string; groupName: string; appName: string; path: string; pathFileName: string; label: string }|{ type: 'separator' })[]} 検索結果
	 */
	BuildSearchResults: function (query) {
		// 表示中の保存データ。未読込なら検索結果は空
		const DATA = TMS_AL.ScreenMain._data;

		// 保存データが無いときは空配列
		if (!DATA) {
			return [];
		}

		// アプリ ID からアプリを引く表。DOM 行の ID が未知なら結果に入れない
		const APPS_BY_ID   = new Map(DATA.apps.map((app) => [app.id, app]));
		// グループ ID からグループを引く表。未知の所属は未分類名で表示する
		const GROUPS_BY_ID = new Map(DATA.groups.map((group) => [group.id, group]));
		// 名前かファイル名が連続部分一致した行。DOM 順
		const PARTIAL      = [];
		// 文字の出現だけでは一致した行。部分一致の後ろに置く
		const OTHER        = [];

		document.querySelectorAll('.tms-al-app-row').forEach((rowEl) => {
			// 行のアプリ ID。属性が無いときは空文字
			const APP_ID = rowEl.getAttribute('data-app-id') ?? '';
			// その ID のアプリ。保存データに無い行は検索しない
			const APP    = APPS_BY_ID.get(APP_ID);

			// アプリが無い、または名前とファイル名のどちらも文字数が足りないときは結果に入れない。どちらか一方で足りる
			if (!APP || !TMS_AL.Search.MatchesApp(APP.name, APP.path, query)) {
				return;
			}

			// 所属グループ。削除済み ID のときは名前を未分類にする
			const GROUP          = GROUPS_BY_ID.get(APP.groupId);
			// 表示するグループ名。グループが無いときは未分類
			const GROUP_NAME     = GROUP?.name ?? TMS_AL_COMMON.Const.UNCATEGORIZED_NAME;
			// 実行パスのファイル名。パスが空なら空文字で、名前側だけが検索対象
			const PATH_FILE_NAME = TMS_AL.Search.GetPathFileName(APP.path);
			// 1 件の検索結果。仕切り行ではない
			const ITEM           = {
				// 起動とプレビューに使うアプリ ID
				appId: APP.id,
				// プレビューで開くグループ ID
				groupId: APP.groupId,
				// 結果行の先頭に出すグループ名
				groupName: GROUP_NAME,
				// 強調対象のアプリ名
				appName: APP.name,
				// ツールチップに出す実行パス。空ならパス行を出さない
				path: APP.path,
				// 結果の 2 行目に出すファイル名。空なら出さない
				pathFileName: PATH_FILE_NAME,
				// 読み上げとツールチップ用のラベル
				label: `${GROUP_NAME}：${APP.name}`
			};

			// 名前かファイル名が連続部分一致するときは上段へ入れる
			if (TMS_AL.Search.ContainsApp(APP.name, APP.path, query)) {
				PARTIAL.push(ITEM);
			} else {
				OTHER.push(ITEM);
			}
		});

		return TMS_AL.Search.MergeSearchGroups(PARTIAL, OTHER);
	},

	/**
	 * 検索結果が選択可能な項目か判定する
	 * @param {{ type?: string }|null|undefined} result 検索結果
	 * @returns {boolean} 選択可能ならtrue
	 */
	IsSearchResultSelectable: function (result) {
		return Boolean(result && result.type !== 'separator');
	},

	/**
	 * 矢印キーで移動する次の選択可能な検索結果インデックスを返す
	 * @param {number} start 現在のインデックス（未選択は-1）
	 * @param {number} delta 移動量
	 * @returns {number} 次のインデックス（見つからなければ-1）
	 */
	FindNextSearchResultIndex: function (start, delta) {
		// いまの検索結果。仕切りを含む
		const RESULTS = TMS_AL.ScreenMain._searchResults;
		// 結果件数。0 のときは選択できない
		const COUNT   = RESULTS.length;

		// 結果が無いときは未選択
		if (COUNT === 0) {
			return -1;
		}

		// 走査を始めるインデックス。未選択は -1
		let index = start;

		// 未選択から動くときは、下なら先頭、上なら末尾から始める
		if (index < 0) {
			index = delta > 0 ? 0 : COUNT - 1;
		} else {
			index = (index + delta + COUNT) % COUNT;
		}

		// 仕切りを飛ばした回数。全件見ても選択できる行が無ければ未選択
		for (let step = 0; step < COUNT; step += 1) {
			// 仕切りでない行ならそこを選択位置にする
			if (TMS_AL.ScreenMain.IsSearchResultSelectable(RESULTS[index])) {
				return index;
			}

			index = (index + delta + COUNT) % COUNT;
		}

		return -1;
	},

	/** 検索プレビューだけを解除する */
	ClearSearchPreview: function () {
		// プレビュー中のアプリ行があるときだけ強調を外す
		if (TMS_AL.ScreenMain._searchPreviewAppId) {
			// 強調中のアプリ行。DOM から消えていれば何もしない
			const ROW_EL = document.querySelector(`.tms-al-app-row[data-app-id="${TMS_AL.ScreenMain._searchPreviewAppId}"]`);

			ROW_EL?.classList.remove('tms-al-app-row-search-preview');
		}

		// プレビューで開いたグループであり、かつ本来は閉じているときだけ閉じ戻す。どちらか欠けると開いたまま
		if (TMS_AL.ScreenMain._searchPreviewGroupId && !TMS_AL.ScreenMain._groupExpanded[TMS_AL.ScreenMain._searchPreviewGroupId]) {
			// 一時的に開いたグループ。DOM に無ければ閉じ戻せない
			const GROUP_EL = document.querySelector(`.tms-al-group[data-group-id="${TMS_AL.ScreenMain._searchPreviewGroupId}"]`);

			GROUP_EL?.classList.remove('tms-al-group-expanded');

			// 開閉アイコン。グループが無いときは更新しない
			const ICON_EL = GROUP_EL?.querySelector('.tms-al-group-toggle-icon');

			// アイコンがあるときだけ閉じた印へ戻す
			if (ICON_EL) {
				ICON_EL.textContent = '▶';
			}
		}

		TMS_AL.ScreenMain._searchPreviewAppId   = null;
		TMS_AL.ScreenMain._searchPreviewGroupId = null;
	},

	/**
	 * 指定検索結果を選択してプレビューする
	 * @param {number} index 検索結果インデックス
	 */
	SelectSearchResult: function (index) {
		// 検索結果リスト。無いときは選択表示を更新できない
		const RESULTS_EL = document.getElementById('tmsAlSearchResults');
		// 検索入力。無いときはアクティブ子孫を更新できない
		const INPUT_EL   = document.getElementById('tmsAlSearchInput');

		TMS_AL.ScreenMain.ClearSearchPreview();

		// 範囲外、または仕切りのときは選択を解除する。インデックスが範囲外なら選択可能判定の前に切れる
		if (index < 0 || index >= TMS_AL.ScreenMain._searchResults.length || !TMS_AL.ScreenMain.IsSearchResultSelectable(TMS_AL.ScreenMain._searchResults[index])) {
			TMS_AL.ScreenMain._searchSelectedIndex = -1;
			RESULTS_EL?.querySelectorAll('[role="option"]').forEach((option) => {
				option.setAttribute('aria-selected', 'false');
			});

			// 入力欄があるときだけアクティブ子孫を外す
			if (INPUT_EL) {
				INPUT_EL.removeAttribute('aria-activedescendant');
			}
			return;
		}

		// 選択する検索結果。上の条件で仕切りは除外済み
		const RESULT   = TMS_AL.ScreenMain._searchResults[index];
		// プレビューで開くグループ。DOM に無ければ開閉だけスキップする
		const GROUP_EL = document.querySelector(`.tms-al-group[data-group-id="${RESULT.groupId}"]`);
		// 強調するアプリ行。DOM に無ければスクロールしない
		const ROW_EL   = document.querySelector(`.tms-al-app-row[data-app-id="${RESULT.appId}"]`);

		TMS_AL.ScreenMain._searchSelectedIndex  = index;
		TMS_AL.ScreenMain._searchPreviewAppId   = RESULT.appId;
		TMS_AL.ScreenMain._searchPreviewGroupId = RESULT.groupId;

		// グループが DOM にあるときだけ開き、アイコンを展開にする
		if (GROUP_EL) {
			GROUP_EL.classList.add('tms-al-group-expanded');
			// 開閉アイコン。無いときは印を変えない
			const ICON_EL = GROUP_EL.querySelector('.tms-al-group-toggle-icon');

			// アイコンがあるときだけ展開の印にする
			if (ICON_EL) {
				ICON_EL.textContent = '▼';
			}
		}

		ROW_EL?.classList.add('tms-al-app-row-search-preview');
		ROW_EL?.scrollIntoView({
			// プレビュー先をなめらかに見せる
			behavior: 'smooth',
			// 見えていればスクロール量を最小にする
			block: 'nearest'
		});

		RESULTS_EL?.querySelectorAll('[role="option"]').forEach((option) => {
			// オプション ID から取り出したインデックス。ID 形式が違うときは NaN で未選択になる
			const OPTION_INDEX = Number(option.id.replace('tmsAlSearchOption', ''));

			option.setAttribute('aria-selected', OPTION_INDEX === index ? 'true' : 'false');
		});

		// 選択中オプション。DOM に無ければスクロールもアクティブ子孫も更新しない
		const SELECTED_OPTION = document.getElementById(`tmsAlSearchOption${index}`);
		SELECTED_OPTION?.scrollIntoView({
			// 結果リスト内で、見えていれば大きく動かさない
			block: 'nearest'
		});

		// 入力欄と選択オプションが両方あるときだけ、アクティブ子孫をその ID にする。どちらか欠けると更新しない
		if (INPUT_EL && SELECTED_OPTION) {
			INPUT_EL.setAttribute('aria-activedescendant', SELECTED_OPTION.id);
		}
	},

	/**
	 * 検索ハイライト付きのテキストを要素へ追加する
	 * @param {HTMLElement} parentEl 追加先要素
	 * @param {string} text 表示文字列
	 * @param {string} query 検索文字列
	 */
	AppendHighlightedSearchText: function (parentEl, text, query) {
		// 強調計算が返した区間。強調しない区間と mark を交互に足す
		for (const PART of TMS_AL.Search.BuildHighlightParts(text, query)) {
			// 強調しない区間はテキストノードのまま足す
			if (!PART.highlight) {
				parentEl.appendChild(document.createTextNode(PART.text));
				continue;
			}

			// 強調区間の mark。連続一致と 1 文字一致でクラスを分ける
			const MARK_EL       = document.createElement('mark');
			MARK_EL.className   = 'tms-al-search-highlight';
			MARK_EL.textContent = PART.text;

			// 連続ではない 1 文字一致のときだけ薄い強調クラスを足す
			if (PART.kind === 'character') {
				MARK_EL.classList.add('tms-al-search-highlight-character');
			}

			parentEl.appendChild(MARK_EL);
		}
	},

	/**
	 * 検索結果オプション要素を生成する
	 * @param {{ appId: string; groupName: string; appName: string; path: string; pathFileName: string; label: string }} result 検索結果
	 * @param {number} index 検索結果インデックス
	 * @param {string} query 検索文字列
	 * @returns {HTMLElement} 検索結果オプション要素
	 */
	CreateSearchOptionElement: function (result, index, query) {
		// 1 件の検索結果オプション
		const OPTION_EL = document.createElement('div');
		// ツールチップ。パスがあるときだけ改行してパスを足す
		const TITLE     = result.path ? `${result.label}\n${result.path}` : result.label;

		OPTION_EL.id        = `tmsAlSearchOption${index}`;
		OPTION_EL.className = 'tms-al-search-option';
		OPTION_EL.title     = TITLE;
		OPTION_EL.setAttribute('role', 'option');
		OPTION_EL.setAttribute('aria-selected', 'false');
		OPTION_EL.setAttribute('aria-label', result.pathFileName ? `${result.label} ${result.pathFileName}` : result.label);

		// グループ名とアプリ名の行
		const PRIMARY_LINE_EL = document.createElement('div');
		// グループ名。アプリ名だけを強調対象にするため分ける
		const GROUP_NAME_EL   = document.createElement('span');

		PRIMARY_LINE_EL.className = 'tms-al-search-option-line tms-al-search-option-line-primary';
		GROUP_NAME_EL.className   = 'tms-al-search-group-name';
		GROUP_NAME_EL.textContent = `${result.groupName}：`;
		PRIMARY_LINE_EL.appendChild(GROUP_NAME_EL);
		TMS_AL.ScreenMain.AppendHighlightedSearchText(PRIMARY_LINE_EL, result.appName, query);
		OPTION_EL.appendChild(PRIMARY_LINE_EL);

		// ファイル名があるときだけ 2 行目を出す。空ならパス行は作らない
		if (result.pathFileName) {
			// ファイル名の行。ツールチップにはフルパスを出す
			const PATH_LINE_EL = document.createElement('div');

			PATH_LINE_EL.className = 'tms-al-search-option-line tms-al-search-option-line-path';
			PATH_LINE_EL.title     = result.path;
			TMS_AL.ScreenMain.AppendHighlightedSearchText(PATH_LINE_EL, result.pathFileName, query);
			OPTION_EL.appendChild(PATH_LINE_EL);
		}

		OPTION_EL.addEventListener('mouseenter', () => {
			TMS_AL.ScreenMain.SelectSearchResult(index);
		});
		OPTION_EL.addEventListener('click', () => {
			TMS_AL.ScreenMain.SelectSearchResult(index);
			TMS_AL.ScreenMain.LaunchApp(result.appId);
		});

		return OPTION_EL;
	},

	/**
	 * 入力値から検索結果リストを更新する
	 */
	UpdateSearchResults: function () {
		// 検索入力。input でないときは結果を更新できない
		const INPUT_EL   = document.getElementById('tmsAlSearchInput');
		// 結果リスト。無いときは描画できない
		const RESULTS_EL = document.getElementById('tmsAlSearchResults');

		// 入力が input でない、または結果リストが無いときは何もしない。どちらか一方で足りる
		if (!(INPUT_EL instanceof HTMLInputElement) || !RESULTS_EL) {
			return;
		}

		TMS_AL.ScreenMain.ClearSearchPreview();
		TMS_AL.ScreenMain._searchSelectedIndex = -1;
		RESULTS_EL.innerHTML                   = '';

		// 空白を除くと検索文字列が空なら、結果を閉じて選択も消す
		if (!TMS_AL.Search.Normalize(INPUT_EL.value)) {
			TMS_AL.ScreenMain._searchResults = [];
			RESULTS_EL.hidden                = true;
			INPUT_EL.setAttribute('aria-expanded', 'false');
			INPUT_EL.removeAttribute('aria-activedescendant');
			return;
		}

		TMS_AL.ScreenMain._searchResults = TMS_AL.ScreenMain.BuildSearchResults(INPUT_EL.value);

		// 一致が 0 件のときは空メッセージだけ出す
		if (TMS_AL.ScreenMain._searchResults.length === 0) {
			// 該当なしの表示。選択はできない
			const EMPTY_EL       = document.createElement('div');
			EMPTY_EL.className   = 'tms-al-search-empty';
			EMPTY_EL.textContent = '該当するアプリはありません';
			RESULTS_EL.appendChild(EMPTY_EL);
		} else {
			TMS_AL.ScreenMain._searchResults.forEach((result, index) => {
				// 仕切りはアプリ行にせず、選択できない区切りだけ出す
				if (result.type === 'separator') {
					// 部分一致と文字一致の境目
					const SEPARATOR_EL     = document.createElement('div');
					SEPARATOR_EL.className = 'tms-al-search-separator';
					SEPARATOR_EL.setAttribute('role', 'separator');
					RESULTS_EL.appendChild(SEPARATOR_EL);
					return;
				}

				RESULTS_EL.appendChild(TMS_AL.ScreenMain.CreateSearchOptionElement(result, index, INPUT_EL.value));
			});
		}

		RESULTS_EL.hidden = false;
		INPUT_EL.setAttribute('aria-expanded', 'true');
	},

	/** 検索条件・結果・プレビューをクリアする */
	ClearSearch: function () {
		// 検索入力。input のときだけ文字と aria を消す
		const INPUT_EL   = document.getElementById('tmsAlSearchInput');
		// 結果リスト。無いときは非表示にできない
		const RESULTS_EL = document.getElementById('tmsAlSearchResults');

		TMS_AL.ScreenMain.ClearSearchPreview();
		TMS_AL.ScreenMain._searchResults       = [];
		TMS_AL.ScreenMain._searchSelectedIndex = -1;

		// 入力が input のときだけ文字と展開状態を消す
		if (INPUT_EL instanceof HTMLInputElement) {
			INPUT_EL.value = '';
			INPUT_EL.setAttribute('aria-expanded', 'false');
			INPUT_EL.removeAttribute('aria-activedescendant');
		}

		// 結果リストがあるときだけ中身を消して隠す
		if (RESULTS_EL) {
			RESULTS_EL.innerHTML = '';
			RESULTS_EL.hidden    = true;
		}
	},

	/**
	 * 画面上に検索以外のモーダルが表示されているか判定する
	 * @returns {boolean} 表示中のモーダルがあれば true
	 */
	HasOpenModal: function () {
		return [...document.querySelectorAll('.tms-al-modal')].some((modal) => modal instanceof HTMLElement && !modal.hidden);
	},

	/**
	 * アプリ検索入力へフォーカスする
	 */
	FocusSearchInput: function () {
		// モーダルが開いている、またはウィンドウがフォーカスされていないときは検索へ移さない。どちらか一方で足りる
		if (TMS_AL.ScreenMain.HasOpenModal() || !document.body.classList.contains(TMS_AL.Const.WINDOW_FOCUSED_CLASS)) {
			return;
		}

		// 検索入力。input でない、または無効ならフォーカスしない
		const INPUT_EL = document.getElementById('tmsAlSearchInput');

		// 入力欄であり、かつ無効でないときだけフォーカスする。どちらか欠けると移さない
		if (INPUT_EL instanceof HTMLInputElement && !INPUT_EL.disabled) {
			INPUT_EL.focus({
				// 検索欄へ移しても一覧のスクロール位置は変えない
				preventScroll: true
			});
		}
	},

	/**
	 * ウィンドウフォーカス変更時の画面操作を処理する
	 * @param {boolean} focused フォーカス中なら true
	 */
	HandleWindowFocusChanged: function (focused) {
		// フォーカスを失ったときは検索へ移さない
		if (!focused) {
			return;
		}

		window.setTimeout(() => {
			TMS_AL.ScreenMain.FocusSearchInput();
		}, 0);
	},

	/**
	 * 検索ボックス外のキー操作を処理する
	 * @param {KeyboardEvent} event キーイベント
	 */
	HandleGlobalKeyDown: function (event) {
		// Escape でない、またはモーダルが開いているときは検索クリアに使わない。どちらか一方で足りる
		if (event.key !== 'Escape' || TMS_AL.ScreenMain.HasOpenModal()) {
			return;
		}

		// 検索入力。input でない、またはフォーカス中ならこのグローバル処理はしない
		const INPUT_EL   = document.getElementById('tmsAlSearchInput');
		// 結果リスト。無い、または隠れているときはクリア対象が無いことがある
		const RESULTS_EL = document.getElementById('tmsAlSearchResults');

		// 入力が input でない、またはすでに検索欄が対象なら何もしない。どちらか一方で足りる
		if (!(INPUT_EL instanceof HTMLInputElement) || event.target === INPUT_EL) {
			return;
		}

		// 入力が空であり、かつ結果が無い、または隠れているときは消すものがない。入力が残っているか結果が見えていればクリアする
		if (!INPUT_EL.value && (!RESULTS_EL || RESULTS_EL.hidden)) {
			return;
		}

		event.preventDefault();
		TMS_AL.ScreenMain.ClearSearch();
	},

	/**
	 * 検索ボックスのキー操作を処理する
	 * @param {KeyboardEvent} event キーイベント
	 */
	HandleSearchKeyDown: function (event) {
		// Escape は検索条件と結果とプレビューを消す
		if (event.key === 'Escape') {
			event.preventDefault();
			TMS_AL.ScreenMain.ClearSearch();
			return;
		}

		// 結果件数。0 のときは矢印も Enter も移動先が無い
		const COUNT = TMS_AL.ScreenMain._searchResults.length;

		// 結果が無いときはキーで選択しない
		if (COUNT === 0) {
			return;
		}

		// 下または上の矢印のときだけ選択を動かす。どちらか一方で足りる
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			// 下は +1、上は -1。仕切りは FindNext が飛ばす
			const DELTA = event.key === 'ArrowDown' ? 1 : -1;
			// 次に選択できるインデックス。見つからなければ -1
			const NEXT  = TMS_AL.ScreenMain.FindNextSearchResultIndex(TMS_AL.ScreenMain._searchSelectedIndex, DELTA);

			TMS_AL.ScreenMain.SelectSearchResult(NEXT);
			return;
		}

		// Enter であり、かつ何か選択されているときだけ起動する。未選択の Enter は何もしない
		if (event.key === 'Enter' && TMS_AL.ScreenMain._searchSelectedIndex >= 0) {
			event.preventDefault();
			// 選択中の結果。仕切りなら起動しない
			const RESULT = TMS_AL.ScreenMain._searchResults[TMS_AL.ScreenMain._searchSelectedIndex];

			// 仕切りは起動できない
			if (!TMS_AL.ScreenMain.IsSearchResultSelectable(RESULT)) {
				return;
			}

			TMS_AL.ScreenMain.LaunchApp(RESULT.appId);
		}
	},

	/**
	 * 並べ替え後に order / groupId を再計算する
	 * @returns {Promise<void>}
	 */
	RecalculateOrdersFromDom: async function () {
		// 表示中の保存データ。未読込なら順序を書き戻せない
		const DATA     = TMS_AL.ScreenMain._data;
		// 有効なグループリスト。幅で隠れているペインは含まない
		const LIST_ELS = TMS_AL.ScreenMain.GetActiveGroupListElements();

		// 保存データが無い、またはリストが 0 件なら保存しない。どちらか一方で足りる
		if (!DATA || LIST_ELS.length === 0) {
			return;
		}

		// 複数ペインのときだけ、ドロップ先のペインをグループへ書き戻す
		const MULTI_PANE = TMS_AL.ScreenMain.IsMultiPaneActive();

		// 有効なペインのリスト要素
		for (const LIST_EL of LIST_ELS) {
			// このリストのペイン名。属性が無いときは左として書く
			const PANE      = LIST_EL.getAttribute('data-pane') ?? 'left';
			// そのペインに並んでいるグループ。DOM 順が新しい order
			const GROUP_ELS = LIST_EL.querySelectorAll('.tms-al-group');

			GROUP_ELS.forEach((groupEl, groupIndex) => {
				// グループ ID。属性が無い行は保存データと一致しない
				const GROUP_ID = groupEl.getAttribute('data-group-id');
				// 対応する保存データ。未知 ID は飛ばす
				const GROUP    = DATA.groups.find((g) => g.id === GROUP_ID);

				// グループが無い、または未分類は並びとペインをここで変えない。どちらか一方で足りる
				if (!GROUP || GROUP.isUncategorized) {
					return;
				}

				GROUP.order = groupIndex;

				// 複数ペインのときだけ、いま入っているペインを保存する
				if (MULTI_PANE) {
					GROUP.pane = /** @type {'left' | 'center' | 'right'} */ (PANE);
				}
			});
		}

		// 未分類グループ。あるときだけ order を末尾固定にする
		const UNCATEGORIZED = TMS_AL.ScreenMain.FindUncategorizedGroup();

		// 未分類があるときだけ並びを固定値にする。ドラッグでは動かさない
		if (UNCATEGORIZED) {
			UNCATEGORIZED.order = 9999;
		}

		// アプリ行の所属と order を DOM 順で書き戻す
		for (const LIST_EL of LIST_ELS) {
			// そのリスト内のグループ
			const GROUP_ELS = LIST_EL.querySelectorAll('.tms-al-group');

			GROUP_ELS.forEach((groupEl) => {
				// 行の新しい所属グループ ID。属性が無いときは既存の所属を残す
				const GROUP_ID = groupEl.getAttribute('data-group-id');
				// グループ内のアプリ行。DOM 順が新しい order
				const ROWS     = groupEl.querySelectorAll('.tms-al-app-row');

				ROWS.forEach((rowEl, rowIndex) => {
					// アプリ ID。属性が無い行は保存データと一致しない
					const APP_ID = rowEl.getAttribute('data-app-id');
					// 対応するアプリ。未知 ID は飛ばす
					const APP    = DATA.apps.find((item) => item.id === APP_ID);

					// アプリが残っているときだけ所属と順序を書き換える
					if (APP) {
						APP.groupId = GROUP_ID ?? APP.groupId;
						APP.order   = rowIndex;
					}
				});
			});
		}

		await TMS_AL.ScreenMain.SaveData(true);
	},

	/**
	 * アプリ行のアイコンを非同期読込
	 * @param {HTMLElement} rowEl 行要素
	 * @param {import('../../main/types').LauncherApp} app アプリ
	 * @returns {Promise<void>}
	 */
	LoadAppRowIcon: async function (rowEl, app) {
		// アイコン画像。img でないときは読み込まない
		const IMG_EL      = rowEl.querySelector('.tms-al-app-row-icon');
		// 画像が無いときの代替。要素でないときは切り替えられない
		const FALLBACK_EL = rowEl.querySelector('.tms-al-app-row-icon-fallback');

		// 画像か代替が要素でないとアイコンを出せない。どちらか欠けると何もしない
		if (!(IMG_EL instanceof HTMLImageElement) || !(FALLBACK_EL instanceof HTMLElement)) {
			return;
		}

		// 表示に使うパス。カスタム指定があり、かつパスがあるときだけ実行パスの代わりに使う
		const ICON_PATH = app.iconMode === 'custom' && app.customIconPath ? app.customIconPath : app.path;

		// パスが空なら既定の代替表示のままにする
		if (TMS_AL_COMMON.Funcs.IsEmpty(ICON_PATH)) {
			return;
		}

		// 取得した data URL。取れないときは代替表示のまま
		const DATA_URL = await window.launcherApi.GetIcon(ICON_PATH);

		// data URL があるときだけ画像を出して代替を隠す
		if (DATA_URL) {
			IMG_EL.src         = DATA_URL;
			IMG_EL.hidden      = false;
			FALLBACK_EL.hidden = true;
		}
	},

	/**
	 * パス存在警告を表示
	 * @param {HTMLElement} rowEl 行要素
	 * @param {string} filePath パス
	 * @returns {Promise<void>}
	 */
	UpdatePathWarning: async function (rowEl, filePath) {
		// パス警告の印。要素でないときは表示を切り替えられない
		const WARN_EL = rowEl.querySelector('.tms-al-app-row-warn');

		// 警告要素が無いときは何もしない
		if (!(WARN_EL instanceof HTMLElement)) {
			return;
		}

		// 実行ファイルとして妥当か。不正なら存在確認はしない
		const VALID  = await window.launcherApi.IsValidExecutablePath(filePath);
		// パスが存在するか。妥当でないときは false で警告を出す
		const EXISTS = VALID ? await window.launcherApi.PathExists(filePath) : false;

		WARN_EL.hidden = VALID && EXISTS;
	},

	/**
	 * アプリ行 DOM を生成する
	 * @param {import('../../main/types').LauncherApp} app アプリ
	 * @returns {HTMLElement} 行要素
	 */
	CreateAppRowElement: function (app) {
		// アプリ 1 行の要素
		const ROW_EL     = document.createElement('div');
		// 行に出すファイル名。フルパスはツールチップ側
		const PATH_LABEL = TMS_AL_COMMON.Funcs.GetPathBasename(app.path);

		ROW_EL.className = `tms-al-app-row${TMS_AL.ScreenMain._runningAppIds.has(app.id) ? ' tms-al-app-row-running' : ''}`;
		ROW_EL.setAttribute('data-app-id', app.id);

		ROW_EL.innerHTML = ['<span class="tms-al-app-row-drag" title="ドラッグで並べ替え">⠿</span>', '<span class="tms-al-app-row-icon-wrap">', '<img class="tms-al-app-row-icon" alt="" hidden>', '<span class="tms-al-app-row-icon tms-al-app-row-icon-fallback">📄</span>', '</span>', `<a class="tms-al-app-row-name tms-al-app-row-name-link" href="#" title="${TMS_AL_COMMON.Funcs.EscapeHtml(app.name)}">${TMS_AL_COMMON.Funcs.EscapeHtml(app.name)}</a>`, `<span class="tms-al-app-row-path" title="${TMS_AL_COMMON.Funcs.EscapeHtml(app.path)}">${TMS_AL_COMMON.Funcs.EscapeHtml(PATH_LABEL)}</span>`, `<span class="tms-al-app-row-running-state" title="起動中" aria-label="起動中"${TMS_AL.ScreenMain._runningAppIds.has(app.id) ? '' : ' hidden'}></span>`, '<span class="tms-al-app-row-warn" title="パスが存在しません" hidden>⚠</span>', '<span class="tms-al-app-row-actions">', '<button class="tms-al-btn tms-al-btn-small" type="button" data-action="edit">編集</button>', '<button class="tms-al-btn tms-al-btn-small tms-al-btn-danger" type="button" data-action="delete">削除</button>', '</span>'].join('');

		// アプリ名のリンク。a でないときは起動クリックを付けない
		const NAME_LINK = ROW_EL.querySelector('.tms-al-app-row-name-link');
		// フォールバックではないアイコン画像。img のときだけクリックで起動する
		const ICON_IMG  = ROW_EL.querySelector('.tms-al-app-row-icon:not(.tms-al-app-row-icon-fallback)');

		ROW_EL.addEventListener('contextmenu', (event) => {
			TMS_AL.ScreenMain.OpenAppContextMenu(app.id, event);
		});

		// 名前リンクが a のときだけ、遷移せず起動する
		if (NAME_LINK instanceof HTMLAnchorElement) {
			NAME_LINK.addEventListener('click', (event) => {
				event.preventDefault();
				TMS_AL.ScreenMain.LaunchApp(app.id);
			});
		}

		// アイコン画像のときだけ、クリックで起動する
		if (ICON_IMG instanceof HTMLImageElement) {
			ICON_IMG.style.cursor = 'pointer';
			ICON_IMG.addEventListener('click', () => {
				TMS_AL.ScreenMain.LaunchApp(app.id);
			});
		}

		// 編集ボタン。無い行は編集を開けない
		const EDIT_BTN = ROW_EL.querySelector('[data-action="edit"]');

		// 編集ボタンがあるときだけ編集モーダルを開く
		if (EDIT_BTN) {
			EDIT_BTN.addEventListener('click', () => {
				TMS_AL.ScreenModalEdit.OpenEdit(app.id);
			});
		}

		// 削除ボタン。無い行は削除できない
		const DELETE_BTN = ROW_EL.querySelector('[data-action="delete"]');

		// 削除ボタンがあるときだけ削除確認を出す
		if (DELETE_BTN) {
			DELETE_BTN.addEventListener('click', () => {
				TMS_AL.ScreenMain.DeleteApp(app.id);
			});
		}

		TMS_AL.ScreenMain.LoadAppRowIcon(ROW_EL, app);
		TMS_AL.ScreenMain.UpdatePathWarning(ROW_EL, app.path);

		return ROW_EL;
	},

	/**
	 * グループ DOM を生成する
	 * @param {import('../../main/types').LauncherGroup} group グループ
	 * @returns {HTMLElement} グループ要素
	 */
	CreateGroupElement: function (group) {
		// このグループを開いて描くか。未記録のときは開く
		const IS_EXPANDED = TMS_AL.ScreenMain._groupExpanded[group.id] ?? true;
		// グループ内アプリ。order 昇順
		const APPS        = TMS_AL.ScreenMain.GetAppsForGroup(group.id);
		// グループ 1 件の要素
		const GROUP_EL    = document.createElement('section');

		GROUP_EL.className = `tms-al-group${IS_EXPANDED ? ' tms-al-group-expanded' : ''}${group.isUncategorized ? ' tms-al-group-fixed' : ''}`;
		GROUP_EL.setAttribute('data-group-id', group.id);
		GROUP_EL.setAttribute('role', 'listitem');

		// 未分類はドラッグできない空き。それ以外は並べ替えハンドル
		const DRAG_HANDLE = group.isUncategorized ? '<span class="tms-al-group-toggle"></span>' : '<span class="tms-al-group-drag-handle tms-al-group-toggle" title="ドラッグで並べ替え">⠿</span>';

		// このグループへアプリを足すボタン。未分類でも出す
		const ADD_APP_BUTTON = '<button class="tms-al-btn tms-al-btn-small" type="button" data-action="add-app" title="アプリを追加" aria-label="アプリを追加">＋</button>';
		// 追加、改名、削除。未分類は追加だけ
		const GROUP_ACTIONS  = ['<span class="tms-al-group-actions">', ADD_APP_BUTTON, group.isUncategorized ? '' : '<button class="tms-al-btn tms-al-btn-small" type="button" data-action="rename">改名</button>', group.isUncategorized ? '' : '<button class="tms-al-btn tms-al-btn-small tms-al-btn-danger" type="button" data-action="delete">削除</button>', '</span>'].join('');

		// 開閉の印。開いているときは下向き
		const TOGGLE_ICON = IS_EXPANDED ? '▼' : '▶';

		GROUP_EL.innerHTML = ['<div class="tms-al-group-header">', DRAG_HANDLE, `<span class="tms-al-group-toggle-icon">${TOGGLE_ICON}</span>`, `<span class="tms-al-group-name">${TMS_AL_COMMON.Funcs.EscapeHtml(group.name)}</span>`, `<span class="tms-al-group-count">(${APPS.length})</span>`, GROUP_ACTIONS, '</div>', '<div class="tms-al-group-apps"></div>'].join('');

		// 見出し。無いときは開閉クリックを付けない
		const HEADER_EL = GROUP_EL.querySelector('.tms-al-group-header');
		// アプリ行の入れ物。無いときは行を足せない
		const APPS_EL   = GROUP_EL.querySelector('.tms-al-group-apps');

		// 見出しがあるときだけ、ボタンとハンドル以外のクリックで開閉する
		if (HEADER_EL) {
			HEADER_EL.addEventListener('click', (event) => {
				// ドラッグ直後の click は開閉にしない
				if (TMS_AL.RowDrag.ConsumeClick()) {
					return;
				}

				// クリック対象が要素でないときは開閉しない
				if (!(event.target instanceof HTMLElement)) {
					return;
				}

				// ボタンかドラッグハンドル上のクリックは開閉にしない
				if (event.target.closest('button, .tms-al-group-drag-handle')) {
					return;
				}

				TMS_AL.ScreenMain.ToggleGroup(group.id);
			});
		}

		// 追加ボタン。無いグループはここから新規登録を開けない
		const ADD_APP_BTN = GROUP_EL.querySelector('[data-action="add-app"]');

		// 追加ボタンがあるときだけ、そのグループを選んで新規モーダルを開く
		if (ADD_APP_BTN) {
			ADD_APP_BTN.addEventListener('click', (event) => {
				event.stopPropagation();
				TMS_AL.ScreenModalEdit.OpenNew(group.id);
			});
		}

		// 改名ボタン。未分類には無い
		const RENAME_BTN = GROUP_EL.querySelector('[data-action="rename"]');

		// 改名ボタンがあるときだけ名前の入力を開く
		if (RENAME_BTN) {
			RENAME_BTN.addEventListener('click', (event) => {
				event.stopPropagation();
				TMS_AL.ScreenMain.RenameGroup(group.id);
			});
		}

		// 削除ボタン。未分類には無い
		const DELETE_BTN = GROUP_EL.querySelector('[data-action="delete"]');

		// 削除ボタンがあるときだけグループ削除を確認する
		if (DELETE_BTN) {
			DELETE_BTN.addEventListener('click', (event) => {
				event.stopPropagation();
				TMS_AL.ScreenMain.DeleteGroup(group.id);
			});
		}

		// アプリ一覧の要素があるときだけ行を足す
		if (APPS_EL) {
			// このグループのアプリ。order 昇順
			for (const APP of APPS) {
				APPS_EL.appendChild(TMS_AL.ScreenMain.CreateAppRowElement(APP));
			}
		}

		return GROUP_EL;
	},

	/**
	 * 一覧を描画する
	 * @returns {Promise<void>}
	 */
	Render: async function () {
		// 左ペイン。無いと一覧を描けない
		const LEFT_EL   = document.getElementById('tmsAlGroupListLeft');
		// 中央ペイン。無いときは 3 ペインでも中央をスキップする
		const CENTER_EL = document.getElementById('tmsAlGroupListCenter');
		// 右ペイン。無いときは右をスキップする
		const RIGHT_EL  = document.getElementById('tmsAlGroupListRight');
		// アプリが 0 件のときの案内。無いときは出し分けできない
		const EMPTY_EL  = document.getElementById('tmsAlEmptyMessage');
		// 表示中の保存データ。未読込なら描画しない
		const DATA      = TMS_AL.ScreenMain._data;

		// 左ペインか保存データが無いと描画できない。どちらか欠けると何もしない
		if (!LEFT_EL || !DATA) {
			return;
		}

		TMS_AL.ScreenMain.UpdatePaneLayout();

		LEFT_EL.innerHTML = '';

		// 中央ペインがあるときだけ中身を消す
		if (CENTER_EL) {
			CENTER_EL.innerHTML = '';
		}

		// 右ペインがあるときだけ中身を消す
		if (RIGHT_EL) {
			RIGHT_EL.innerHTML = '';
		}

		// 幅を考慮した有効ペイン数
		const ACTIVE_PANE_COUNT = TMS_AL.ScreenMain.GetActivePaneCount();
		// order 昇順のグループ。ペイン振り分けは下で行う
		const GROUPS            = TMS_AL.ScreenMain.GetSortedGroups();

		/**
		 * @param {import('../../main/types').LauncherGroup} a
		 * @param {import('../../main/types').LauncherGroup} b
		 * @returns {number}
		 */
		const COMPARE_GROUP_ORDER = (a, b) => {
			// 未分類は常に後ろ
			if (a.isUncategorized) {
				return 1;
			}

			// 比較先が未分類なら、比較元を前にする
			if (b.isUncategorized) {
				return -1;
			}

			return a.order - b.order;
		};

		// 複数ペインのときはペインごとにグループを分ける
		if (ACTIVE_PANE_COUNT > 1) {
			// ペイン名からリスト要素。中央や右が DOM に無いときは null
			const PANE_ELEMENTS = {
				// 左ペインのリスト。必ずある前提で上を通過している
				left: LEFT_EL,
				// 中央ペイン。無いときは null
				center: CENTER_EL,
				// 右ペイン。無いときは null
				right: RIGHT_EL
			};

			// 有効なペイン名。幅が足りないペインは含まない
			for (const PANE of TMS_AL.ScreenMain.GetActivePaneNames()) {
				// そのペインのリスト。DOM に無ければそのペインは描かない
				const LIST_EL = PANE_ELEMENTS[PANE];

				// リストが無いペインは飛ばす
				if (!LIST_EL) {
					continue;
				}

				// そのペインへ出すグループ。未分類は compare で末尾
				const PANE_GROUPS = GROUPS.filter((group) => TMS_AL.ScreenMain.GetGroupTargetPane(group) === PANE).sort(COMPARE_GROUP_ORDER);

				// そのペインのグループ
				for (const GROUP of PANE_GROUPS) {
					LIST_EL.appendChild(TMS_AL.ScreenMain.CreateGroupElement(GROUP));
				}
			}
		} else {
			// 1 ペインのときは左へ、設定上のペイン順と order で全部出す
			const SINGLE_PANE_GROUPS = [...GROUPS].sort((a, b) => {
				// 未分類は末尾
				if (a.isUncategorized) {
					return 1;
				}

				// 比較先が未分類なら比較元を前にする
				if (b.isUncategorized) {
					return -1;
				}

				// 単一表示でも設定上のペイン順を先に使う
				const PANE_ORDER = {
					// 左を最先頭にする並び値
					left: 0,
					// 中央は左の次
					center: 1,
					// 右は最後
					right: 2
				};
				// 比較元のペイン。未設定は左
				const PANE_A     = a.pane ?? 'left';
				// 比較先のペイン。未設定は左
				const PANE_B     = b.pane ?? 'left';

				// ペインが違うときはペイン順を優先する
				if (PANE_A !== PANE_B) {
					return PANE_ORDER[PANE_A] - PANE_ORDER[PANE_B];
				}

				return a.order - b.order;
			});

			// 左ペインへ出すグループ
			for (const GROUP of SINGLE_PANE_GROUPS) {
				LEFT_EL.appendChild(TMS_AL.ScreenMain.CreateGroupElement(GROUP));
			}
		}

		// 空メッセージがあるときだけ、アプリ 0 件なら表示する
		if (EMPTY_EL) {
			EMPTY_EL.hidden = DATA.apps.length > 0;
		}

		TMS_AL.ScreenMain._lastActivePaneCount = ACTIVE_PANE_COUNT;
		TMS_AL.ScreenMain.ApplyRunningApps({
			// いま起動中と覚えているアプリ ID。描画直後の行へドットを戻す
			appIds: [...TMS_AL.ScreenMain._runningAppIds]
		});

		// 検索欄。文字が残っているときだけ結果を描き直す
		const SEARCH_INPUT = document.getElementById('tmsAlSearchInput');

		// 入力欄であり、かつ検索文字が残っているときだけ結果を更新する。どちらか欠けると結果は閉じたまま
		if (SEARCH_INPUT instanceof HTMLInputElement && SEARCH_INPUT.value) {
			TMS_AL.ScreenMain.UpdateSearchResults();
		}
	},

	/**
	 * グループ開閉を切り替える
	 * @param {string} groupId グループID
	 */
	ToggleGroup: function (groupId) {
		TMS_AL.ScreenMain._groupExpanded[groupId] = !TMS_AL.ScreenMain._groupExpanded[groupId];

		// 開閉するグループ。DOM に無ければ印も更新しない
		const GROUP_EL = document.querySelector(`.tms-al-group[data-group-id="${groupId}"]`);

		// グループ要素が無いときは保存だけ後で行うため、ここで描画更新をやめる
		if (!GROUP_EL) {
			return;
		}

		// 切り替え後に開いているか
		const EXPANDED = TMS_AL.ScreenMain._groupExpanded[groupId];
		// 開閉アイコン。無いときは印を変えない
		const ICON_EL  = GROUP_EL.querySelector('.tms-al-group-toggle-icon');

		GROUP_EL.classList.toggle('tms-al-group-expanded', EXPANDED);

		// アイコンがあるときだけ開閉の印を変える
		if (ICON_EL) {
			ICON_EL.textContent = EXPANDED ? '▼' : '▶';
		}

		TMS_AL.ScreenMain.PersistGroupExpandedStates();
	},

	/**
	 * すべて展開する
	 */
	ExpandAll: function () {
		// 保存データが無いときは展開できない
		if (!TMS_AL.ScreenMain._data) {
			return;
		}

		// 保存データ上のグループ。全部開く
		for (const GROUP of TMS_AL.ScreenMain._data.groups) {
			TMS_AL.ScreenMain._groupExpanded[GROUP.id] = true;
		}

		TMS_AL.ScreenMain.Render();
		TMS_AL.ScreenMain.PersistGroupExpandedStates();
	},

	/**
	 * すべて折りたたむ
	 */
	CollapseAll: function () {
		// 保存データが無いときは折りたためない
		if (!TMS_AL.ScreenMain._data) {
			return;
		}

		// 保存データ上のグループ。全部閉じる
		for (const GROUP of TMS_AL.ScreenMain._data.groups) {
			TMS_AL.ScreenMain._groupExpanded[GROUP.id] = false;
		}

		TMS_AL.ScreenMain.Render();
		TMS_AL.ScreenMain.PersistGroupExpandedStates();
	},

	/**
	 * アプリ右クリックメニューの選択結果を処理する
	 * @param {string} appId アプリID
	 * @param {'launch' | 'runAsAdmin' | 'edit' | 'delete' | null} action 選択アクション
	 * @returns {Promise<void>}
	 */
	HandleAppContextMenuAction: async function (appId, action) {
		// 通常起動
		if (action === 'launch') {
			await TMS_AL.ScreenMain.LaunchApp(appId);
			return;
		}

		// 管理者として起動。オプションが無い通常起動とは分ける
		if (action === 'runAsAdmin') {
			await TMS_AL.ScreenMain.LaunchApp(appId, {
				// 管理者として起動する。未指定の通常起動とは分ける
				runAsAdmin: true
			});
			return;
		}

		// 編集モーダルを開く
		if (action === 'edit') {
			TMS_AL.ScreenModalEdit.OpenEdit(appId);
			return;
		}

		// 削除確認。キャンセルやメニューを閉じた null はここへ入らない
		if (action === 'delete') {
			await TMS_AL.ScreenMain.DeleteApp(appId);
		}
	},

	/**
	 * アプリ右クリックメニューを表示する
	 * @param {string} appId アプリID
	 * @param {MouseEvent} event 右クリックイベント
	 * @returns {Promise<void>}
	 */
	OpenAppContextMenu: async function (appId, event) {
		event.preventDefault();
		event.stopPropagation();

		try {
			// メニューで選んだ操作。閉じたときは null
			const ACTION = await window.launcherApi.ShowAppContextMenu();

			await TMS_AL.ScreenMain.HandleAppContextMenuAction(appId, ACTION);
		} catch (error) {
			TMS_AL.ComFnc.LogError('Failed to show app context menu', {
				// メニューを出そうとしたアプリ ID
				appId,
				// 失敗メッセージ。Error 以外は文字列化する
				error: error instanceof Error ? error.message : String(error)
			});
		}
	},

	/**
	 * アプリを起動する
	 * @param {string} appId アプリID
	 * @param {{ runAsAdmin?: boolean }} [options] 起動オプション
	 * @returns {Promise<void>}
	 */
	LaunchApp: async function (appId, options) {
		// 表示中の保存データ。未読込なら起動できない
		const DATA = TMS_AL.ScreenMain._data;
		// 起動するアプリ。ID が無いときは何もしない
		const APP  = DATA?.apps.find((item) => item.id === appId);

		// アプリか保存データが無いと起動できない。どちらか欠けると何もしない
		if (!APP || !DATA) {
			return;
		}

		// 起動結果。失敗時は error に理由が入る
		const RESULT = await window.launcherApi.LaunchApp({
			// 起動する実行パス
			path: APP.path,
			// 失敗メッセージに出すアプリ名
			name: APP.name,
			// 起動引数。空なら付けない
			args: APP.args,
			// 作業ディレクトリ。空なら実行ファイル側の既定
			workingDir: APP.workingDir,
			// 起動後にランチャーを残すか最小化か終了か
			launchBehavior: DATA.settings.launchBehavior,
			// 管理者として起動するか。未指定は通常起動
			runAsAdmin: options?.runAsAdmin === true
		});

		// 起動できなかったときだけ理由を出す
		if (!RESULT.success) {
			// 詳細メッセージ。error が空なら何も足さない
			const DETAIL = RESULT.error ? `\n${RESULT.error}` : TMS_AL_COMMON.Const.BLANK;
			// 失敗文に出す操作名。管理者指定のときだけ文言を変える
			const ACTION = options?.runAsAdmin === true ? '管理者として起動' : '起動';

			TMS_AL_COMMON.Ui.ShowToast(`「${APP.name}」を${ACTION}できませんでした。パスを確認してください: ${APP.path}${DETAIL}`, 'error');
		}
	},

	/**
	 * アプリを削除する
	 * @param {string} appId アプリID
	 * @returns {Promise<void>}
	 */
	DeleteApp: async function (appId) {
		// 表示中の保存データ。未読込なら削除できない
		const DATA = TMS_AL.ScreenMain._data;
		// 削除するアプリ。ID が無いときは確認も出さない
		const APP  = DATA?.apps.find((item) => item.id === appId);

		// アプリか保存データが無いと削除できない。どちらか欠けると何もしない
		if (!APP || !DATA) {
			return;
		}

		// 確認の結果。キャンセルは false
		const OK = TMS_AL_COMMON.Ui.Confirm(`「${APP.name}」を削除します。よろしいですか？`);

		// キャンセルされたときは一覧を変えない
		if (!OK) {
			return;
		}

		DATA.apps = DATA.apps.filter((item) => item.id !== appId);

		// 保存の成否。失敗時は画面を描き直さない
		const SAVED = await TMS_AL.ScreenMain.SaveData(true);

		// 保存できたときだけ一覧を描き直す
		if (SAVED) {
			await TMS_AL.ScreenMain.Render();
		}
	},

	/**
	 * グループを追加する
	 * @returns {Promise<void>}
	 */
	AddGroup: async function () {
		// 表示中の保存データ。未読込なら追加できない
		const DATA = TMS_AL.ScreenMain._data;
		// 入力されたグループ名。キャンセル時は null
		const NAME = await TMS_AL_COMMON.Ui.PromptAsync('新しいグループ名を入力してください:');

		// 保存データが無い、または名前が空なら追加しない。どちらか一方で足りる
		if (!DATA || TMS_AL_COMMON.Funcs.IsEmpty(NAME)) {
			return;
		}

		// 未分類以外。order の最大をここから取る
		const NORMAL_GROUPS = DATA.groups.filter((g) => !g.isUncategorized);
		// 未分類以外の最大 order。1 件も無いときは -1 で、追加分は 0
		const MAX_ORDER     = NORMAL_GROUPS.reduce((max, g) => Math.max(max, g.order), -1);

		DATA.groups.push({
			// 新規グループ ID
			id: `g-${TMS_AL_COMMON.Funcs.GenerateUuid()}`,
			// 前後空白を除いた名前
			name: NAME.trim(),
			// 未分類以外の末尾。既存が無いときは 0
			order: MAX_ORDER + 1,
			// 未分類ではないのでドラッグと削除ができる
			isUncategorized: false,
			// 追加直後は左ペイン
			pane: 'left'
		});

		// 保存の成否。失敗時は再読込しない
		const SAVED = await TMS_AL.ScreenMain.SaveData(true);

		// 保存できたときだけ読み直して描画する
		if (SAVED) {
			await TMS_AL.ScreenMain.LoadAndRender();
		}
	},

	/**
	 * グループ名を変更する
	 * @param {string} groupId グループID
	 * @returns {Promise<void>}
	 */
	RenameGroup: async function (groupId) {
		// 表示中の保存データ。未読込なら改名できない
		const DATA  = TMS_AL.ScreenMain._data;
		// 改名するグループ。未分類は対象にしない
		const GROUP = DATA?.groups.find((g) => g.id === groupId);

		// グループが無い、または未分類なら改名しない。どちらか一方で足りる
		if (!GROUP || GROUP.isUncategorized) {
			return;
		}

		// 入力された新しい名前。キャンセル時は null
		const NAME = await TMS_AL_COMMON.Ui.PromptAsync('グループ名を入力してください:', GROUP.name);

		// 名前が空、またはキャンセルなら変えない
		if (TMS_AL_COMMON.Funcs.IsEmpty(NAME)) {
			return;
		}

		GROUP.name  = NAME.trim();
		// 保存の成否。失敗時は画面を描き直さない
		const SAVED = await TMS_AL.ScreenMain.SaveData(true);

		// 保存できたときだけ一覧を描き直す
		if (SAVED) {
			await TMS_AL.ScreenMain.Render();
		}
	},

	/**
	 * グループを削除する
	 * @param {string} groupId グループID
	 * @returns {Promise<void>}
	 */
	DeleteGroup: async function (groupId) {
		// 表示中の保存データ。未読込なら削除できない
		const DATA  = TMS_AL.ScreenMain._data;
		// 削除するグループ。未分類は対象にしない
		const GROUP = DATA?.groups.find((g) => g.id === groupId);

		// グループが無い、未分類、または保存データが無いときは削除しない。どれか一つで足りる
		if (!GROUP || GROUP.isUncategorized || !DATA) {
			return;
		}

		// 未分類へ移すアプリ。0 件でも確認文の件数は 0
		const MOVING_APPS = DATA.apps.filter((app) => app.groupId === groupId);
		// 確認文。移動件数を含む
		const MESSAGE     = `グループ「${GROUP.name}」を削除します。所属する ${MOVING_APPS.length} 件のアプリは「未分類」へ移動します。よろしいですか？`;
		// 確認の結果。キャンセルは false
		const OK          = TMS_AL_COMMON.Ui.Confirm(MESSAGE);

		// キャンセルされたときはグループもアプリも動かさない
		if (!OK) {
			return;
		}

		// 移動先の未分類。無いときは作る
		let uncategorized = TMS_AL.ScreenMain.FindUncategorizedGroup();

		// 未分類が無いときだけ新規に作って一覧へ足す
		if (!uncategorized) {
			uncategorized = {
				// 新規の未分類 ID
				id: `g-${TMS_AL_COMMON.Funcs.GenerateUuid()}`,
				// 表示名は共通定数
				name: TMS_AL_COMMON.Const.UNCATEGORIZED_NAME,
				// 常に末尾に置く並び値
				order: 9999,
				// ドラッグも削除もできない固定グループ
				isUncategorized: true
			};
			DATA.groups.push(uncategorized);
		}

		// 未分類内の最大 order。アプリが無いときは -1
		const MAX_ORDER = DATA.apps.filter((app) => app.groupId === uncategorized.id).reduce((max, app) => Math.max(max, app.order), -1);

		MOVING_APPS.forEach((app, index) => {
			app.groupId = uncategorized.id;
			app.order   = MAX_ORDER + 1 + index;
		});

		DATA.groups = DATA.groups.filter((g) => g.id !== groupId);

		// 保存の成否。失敗時は再読込しない
		const SAVED = await TMS_AL.ScreenMain.SaveData(true);

		// 保存できたときだけ読み直して描画する
		if (SAVED) {
			await TMS_AL.ScreenMain.LoadAndRender();
		}
	},

	/**
	 * フッターのバージョン表示を更新する
	 * @returns {Promise<void>}
	 */
	UpdateVersion: async function () {
		// フッターのバージョン表示。無いときは何もしない
		const VERSION_EL = document.getElementById('tmsAlVersion');

		// 表示要素が無いときは取得しない
		if (!VERSION_EL) {
			return;
		}

		try {
			// 実行中の版。version は package の版文字列
			const INFO             = await window.launcherApi.GetVersion();
			VERSION_EL.textContent = `v${INFO.version}`;
		} catch (error) {
			TMS_AL.ComFnc.LogError('Failed to get app version', {
				// 取得失敗のメッセージ。Error 以外は文字列化する
				error: error instanceof Error ? error.message : String(error)
			});
		}
	},

	/**
	 * データを読み込んで画面に反映する
	 * @returns {Promise<void>}
	 */
	LoadAndRender: async function () {
		try {
			// 読み込み結果。失敗時は error があり data は無い
			const RESULT = await window.launcherApi.LoadData();

			// 失敗、またはデータが無いときは描画しない。どちらか一方で足りる
			if (!RESULT.success || !RESULT.data) {
				TMS_AL.ComFnc.LogError('Failed to load data', {
					// 読み込み失敗の理由。成功時はここへ来ない
					error: RESULT.error
				});
				return;
			}

			TMS_AL.ScreenMain._data = RESULT.data;

			// バックアップから復旧したときだけ警告を出す
			if (RESULT.recoveredFromBackup) {
				TMS_AL_COMMON.Ui.ShowToast('データファイルをバックアップから復旧しました。', 'warn');
			}

			TMS_AL.ScreenMain.InitGroupExpandedState();
			await TMS_AL.Theme.Apply(RESULT.data.settings.appearance);
			await window.launcherApi.ApplyLayoutSettings(RESULT.data.settings.paneCount ?? 1);
			await TMS_AL.ScreenMain.Render();

			window.launcherApi.WriteLog('INFO', 'Main screen rendered', {
				// 描画したアプリ件数
				appCount: RESULT.data.apps.length,
				// 描画したグループ件数
				groupCount: RESULT.data.groups.length
			});
		} catch (error) {
			TMS_AL.ComFnc.LogError('Failed to initialize main screen', {
				// 初期化失敗のメッセージ。Error 以外は文字列化する
				error: error instanceof Error ? error.message : String(error)
			});
		}
	},

	/**
	 * イベントハンドラを登録する
	 */
	BindEvents: function () {
		// 設定ボタン。無いときは設定を開けない
		const BTN_SETTINGS     = document.getElementById('tmsAlBtnSettings');
		// すべて折りたたむボタン。無いときはその操作ができない
		const BTN_COLLAPSE_ALL = document.getElementById('tmsAlBtnCollapseAll');
		// すべて展開するボタン。無いときはその操作ができない
		const BTN_EXPAND_ALL   = document.getElementById('tmsAlBtnExpandAll');
		// アプリ追加ボタン。グループ未指定の新規
		const BTN_ADD          = document.getElementById('tmsAlBtnAdd');
		// グループ追加ボタン。無いときはグループを作れない
		const BTN_ADD_GROUP    = document.getElementById('tmsAlBtnAddGroup');
		// 検索入力。input のときだけ検索キーを受ける
		const SEARCH_INPUT     = document.getElementById('tmsAlSearchInput');
		// 検索結果。無いときはマウス離脱で選択解除できない
		const SEARCH_RESULTS   = document.getElementById('tmsAlSearchResults');

		// 設定ボタンがあるときだけ設定モーダルを開く
		if (BTN_SETTINGS) {
			BTN_SETTINGS.addEventListener('click', () => {
				TMS_AL.ScreenModalSettings.Open();
			});
		}

		// 折りたたみボタンがあるときだけ全グループを閉じる
		if (BTN_COLLAPSE_ALL) {
			BTN_COLLAPSE_ALL.addEventListener('click', () => {
				TMS_AL.ScreenMain.CollapseAll();
			});
		}

		// 展開ボタンがあるときだけ全グループを開く
		if (BTN_EXPAND_ALL) {
			BTN_EXPAND_ALL.addEventListener('click', () => {
				TMS_AL.ScreenMain.ExpandAll();
			});
		}

		// 追加ボタンがあるときだけグループ未指定の新規を開く
		if (BTN_ADD) {
			BTN_ADD.addEventListener('click', () => {
				TMS_AL.ScreenModalEdit.OpenNew();
			});
		}

		// グループ追加ボタンがあるときだけ名前入力を開く
		if (BTN_ADD_GROUP) {
			BTN_ADD_GROUP.addEventListener('click', () => {
				TMS_AL.ScreenMain.AddGroup();
			});
		}

		// 検索欄が input のときだけ入力とキーを受ける
		if (SEARCH_INPUT instanceof HTMLInputElement) {
			SEARCH_INPUT.addEventListener('input', TMS_AL.ScreenMain.UpdateSearchResults);
			SEARCH_INPUT.addEventListener('keydown', TMS_AL.ScreenMain.HandleSearchKeyDown);
		}

		window.addEventListener('focus', () => {
			TMS_AL.ScreenMain.HandleWindowFocusChanged(true);
		});
		window.launcherApi.OnWindowFocusChanged((focused) => {
			TMS_AL.ScreenMain.HandleWindowFocusChanged(focused);
		});
		TMS_AL.ScreenMain.HandleWindowFocusChanged(document.hasFocus());

		document.addEventListener('keydown', TMS_AL.ScreenMain.HandleGlobalKeyDown, {
			// 検索欄より先に Escape を見て、モーダル以外の検索を消せるようにする
			capture: true
		});

		SEARCH_RESULTS?.addEventListener('mouseleave', () => {
			TMS_AL.ScreenMain.SelectSearchResult(-1);
		});

		window.addEventListener('resize', () => {
			// 前回の幅判定が残っているときだけ取り消す。連続リサイズでは最後だけ描き直す
			if (TMS_AL.ScreenMain._resizeTimer) {
				clearTimeout(TMS_AL.ScreenMain._resizeTimer);
			}

			TMS_AL.ScreenMain._resizeTimer = setTimeout(async () => {
				// リサイズ後に入るペイン数
				const ACTIVE_COUNT = TMS_AL.ScreenMain.GetActivePaneCount();

				// 有効ペイン数が変わったときだけ一覧を描き直す
				if (TMS_AL.ScreenMain._lastActivePaneCount !== ACTIVE_COUNT) {
					await TMS_AL.ScreenMain.Render();
				}
			}, 150);
		});
	}
});

/**
 * 初期化エントリーポイント
 * @returns {Promise<void>}
 */
TMS_AL.Init = async function () {
	// launcherApi が無い開発外の直開きでは画面を結ばない
	if (!TMS_AL.ComFnc.IsApiAvailable()) {
		console.error(`${TMS_AL_COMMON.Const.LOG_PREFIX} launcherApi is not available`);
		return;
	}

	TMS_AL.Theme.BindWindowFocusEvents();
	TMS_AL.RowDrag.Bind();
	TMS_AL.ScreenMain.BindEvents();

	window.launcherApi.OnThemeChanged(async () => {
		// 現在の外観設定。未読込のときは undefined で、タイトルバー色だけ更新する
		const APPEARANCE = TMS_AL.ScreenMain._data?.settings.appearance;

		// system のときだけ OS の明暗を取り直す。dark と light はクラスを維持する
		if (APPEARANCE === 'system') {
			await TMS_AL.Theme.Apply('system');
			return;
		}

		await TMS_AL.Theme.ApplyWindowChrome();
	});

	window.launcherApi.OnUpdateStatus((payload) => {
		TMS_AL.ScreenMain.HandleUpdateStatus(payload);
	});

	window.launcherApi.OnRunningAppsChanged((payload) => {
		TMS_AL.ScreenMain.ApplyRunningApps(payload);
	});

	window.launcherApi.OnBeforeClose(async () => {
		try {
			TMS_AL.ScreenMain.SyncGroupExpandedStatesToData();
			await TMS_AL.ScreenMain.SaveData(true);
		} finally {
			window.launcherApi.NotifyCloseReady();
		}
	});

	TMS_AL.ScreenMain.UpdateTitle(await window.launcherApi.IsAdministrator());
	await TMS_AL.ScreenMain.UpdateVersion();
	await TMS_AL.ScreenMain.LoadAndRender();
	TMS_AL.ScreenMain.ApplyRunningApps(await window.launcherApi.GetRunningApps());
};

TMS_AL.Init();
