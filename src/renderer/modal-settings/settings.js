/**
 * ペイン数、外観、保存先、更新確認を設定画面から変更する
 * 設定の永続化は launcherApi が行い、このファイルは編集中の値を持つ
 * @file
 */
'use strict';

/**
 * 設定モーダル
 * @namespace TMS_AL
 */
TMS_AL.ScreenModalSettings = {
	/** @type {string} */
	_dataDir: '',

	/** @type {string} */
	_defaultDataDir: '',

	/** @type {boolean} */
	_isPortable: false,

	/** @type {import('../../main/types').LauncherSettings | null} */
	_defaultSettings: null,

	/** @type {{ minWidth: number; minHeight: number; maxWidth: number; maxHeight: number }} */
	_windowLimits: {
		// 幅の下限。単位は px。これより小さい値は補正する
		minWidth: 360,
		// 高さの下限。単位は px
		minHeight: 480,
		// 幅の上限。単位は px。これより大きい値は補正する
		maxWidth: 1920,
		// 高さの上限。単位は px
		maxHeight: 1080
	},

	/** @type {ReturnType<typeof setTimeout> | null} */
	_applyTimer: null,

	/** @type {boolean} */
	_isApplying: false,

	/**
	 * モーダルを初期化する
	 */
	Init: function () {
		// 閉じるボタン。無いときはクリックで閉じられない
		const BTN_CLOSE = document.getElementById('tmsAlBtnSettingsClose');
		// 全項目を既定へ戻すボタン。無いときは一括リセットできない
		const BTN_RESET_ALL = document.getElementById('tmsAlBtnSettingsResetAll');
		// 保存先の参照ボタン。無いときはフォルダダイアログを開けない
		const BTN_BROWSE_DIR = document.getElementById('tmsAlBtnSettingsBrowseDataDir');
		// 現在のウィンドウサイズを採用するボタン。無いときはその操作ができない
		const BTN_USE_CURRENT_SIZE = document.getElementById('tmsAlBtnSettingsUseCurrentSize');
		// 更新確認ボタン。無いときは手動確認できない
		const BTN_CHECK_UPDATE = document.getElementById('tmsAlBtnSettingsCheckUpdate');
		// 背景。無いときは背景クリックで閉じられない
		const BACKDROP = document.getElementById('tmsAlModalSettingsBackdrop');
		// 保存先の入力欄。無いときはパス変更を監視しない
		const INPUT_DATA_DIR = document.getElementById('tmsAlSettingsDataDir');

		// 閉じるボタンがあるときだけ閉じるクリックを受ける
		if (BTN_CLOSE) {
			BTN_CLOSE.addEventListener('click', () => {
				TMS_AL.ScreenModalSettings.Close();
			});
		}

		// 一括リセットボタンがあるときだけ全項目を既定へ戻す
		if (BTN_RESET_ALL) {
			BTN_RESET_ALL.addEventListener('click', () => {
				TMS_AL.ScreenModalSettings.ResetAll();
			});
		}

		// 参照ボタンがあるときだけフォルダダイアログを開く
		if (BTN_BROWSE_DIR) {
			BTN_BROWSE_DIR.addEventListener('click', () => {
				TMS_AL.ScreenModalSettings.BrowseDataDir();
			});
		}

		// 現在サイズのボタンがあるときだけ表示中の寸法を入力欄へ入れる
		if (BTN_USE_CURRENT_SIZE) {
			BTN_USE_CURRENT_SIZE.addEventListener('click', () => {
				TMS_AL.ScreenModalSettings.UseCurrentWindowSize();
			});
		}

		// 更新確認ボタンがあるときだけ手動確認を始める
		if (BTN_CHECK_UPDATE) {
			BTN_CHECK_UPDATE.addEventListener('click', () => {
				TMS_AL.ScreenModalSettings.CheckForUpdates();
			});
		}

		// 背景があるときだけ背景クリックで閉じる
		if (BACKDROP) {
			BACKDROP.addEventListener('click', () => {
				TMS_AL.ScreenModalSettings.Close();
			});
		}

		// 変更のたびに反映する select の ID。ウィンドウ寸法とペイン数は別扱いにする
		const SETTING_INPUTS = ['tmsAlSettingsToggleInitial', 'tmsAlSettingsAppearance', 'tmsAlSettingsLaunchBehavior'];

		// 起動時にサイズを覚えるチェック。無いときは change を受けない
		const REMEMBER_WINDOW_SIZE_EL = document.getElementById('tmsAlSettingsRememberWindowSize');
		// ペイン数の select。無いときは未分類ペインの表示も更新しない
		const PANE_COUNT_EL = document.getElementById('tmsAlSettingsPaneCount');
		// 未分類の配置先。無いときはその変更を反映できない
		const UNCATEGORIZED_PANE_EL = document.getElementById('tmsAlSettingsUncategorizedPane');

		// チェックボックスであるときだけ、覚える設定の変更を反映待ちにする
		if (REMEMBER_WINDOW_SIZE_EL instanceof HTMLInputElement) {
			REMEMBER_WINDOW_SIZE_EL.addEventListener('change', () => {
				TMS_AL.ScreenModalSettings.ScheduleApply();
			});
		}

		// ペイン数の select であるときだけ、数の変更で未分類の選択肢と反映を更新する
		if (PANE_COUNT_EL instanceof HTMLSelectElement) {
			PANE_COUNT_EL.addEventListener('change', () => {
				TMS_AL.ScreenModalSettings.UpdateUncategorizedPaneSectionVisibility();
				TMS_AL.ScreenModalSettings.UpdateUncategorizedPaneOptions();
				TMS_AL.ScreenModalSettings.ScheduleApply();
			});
		}

		// 未分類ペインの select であるときだけ、配置先の変更を反映待ちにする
		if (UNCATEGORIZED_PANE_EL instanceof HTMLSelectElement) {
			UNCATEGORIZED_PANE_EL.addEventListener('change', () => {
				TMS_AL.ScreenModalSettings.ScheduleApply();
			});
		}

		// 開閉初期値、外観、起動後動作の要素 ID
		for (const ID of SETTING_INPUTS) {
			// その設定の入力要素。無いときは監視しない
			const EL = document.getElementById(ID);

			// 要素があるときだけ change と input の両方で反映待ちにする
			if (EL) {
				EL.addEventListener('change', () => {
					TMS_AL.ScreenModalSettings.ScheduleApply();
				});

				EL.addEventListener('input', () => {
					TMS_AL.ScreenModalSettings.ScheduleApply();
				});
			}
		}

		// 幅と高さ。change のときだけ反映し、入力途中の input では確定しない
		const WINDOW_SIZE_INPUTS = ['tmsAlSettingsWindowWidth', 'tmsAlSettingsWindowHeight'];

		// 幅または高さの要素 ID
		for (const ID of WINDOW_SIZE_INPUTS) {
			// 寸法の入力欄。無いときは監視しない
			const EL = document.getElementById(ID);

			// 要素があるときだけ確定時に反映待ちにする
			if (EL) {
				EL.addEventListener('change', () => {
					TMS_AL.ScreenModalSettings.ScheduleApply();
				});
			}
		}

		// 保存先欄が入力要素のときだけ、確定で保存先の移行を始める
		if (INPUT_DATA_DIR instanceof HTMLInputElement) {
			INPUT_DATA_DIR.addEventListener('change', () => {
				TMS_AL.ScreenModalSettings.ApplyDataDirChange();
			});
		}

		// 項目ごとの既定へ戻すボタン。data-settings-reset が項目名
		const RESET_BUTTONS = document.querySelectorAll('[data-settings-reset]');

		// リセットボタン 1 件。属性が空ならクリックしても戻さない
		for (const BUTTON of RESET_BUTTONS) {
			BUTTON.addEventListener('click', () => {
				// 戻す項目名。属性が無いときは空文字ではなく null
				const FIELD = BUTTON.getAttribute('data-settings-reset');

				// 項目名があるときだけその項目を既定へ戻す
				if (FIELD) {
					TMS_AL.ScreenModalSettings.ResetField(FIELD);
				}
			});
		}

		document.addEventListener('keydown', (event) => {
			// 設定モーダル。無い、または非表示ならこのキーは設定向けではない
			const MODAL = document.getElementById('tmsAlModalSettings');

			// モーダルが無い、または隠れているときは何もしない。どちらか一方で足りる
			if (!MODAL || MODAL.hidden) {
				return;
			}

			// Escape は未反映の保存先を確定してから閉じる
			if (event.key === 'Escape') {
				TMS_AL.ScreenModalSettings.Close();
			}
		});
	},

	/**
	 * モーダルを開く
	 * @returns {Promise<void>}
	 */
	Open: async function () {
		await TMS_AL.ScreenModalSettings.LoadMeta();
		await TMS_AL.ScreenModalSettings.RefreshWindowLimits();
		// 起動時にサイズを覚えないときだけ、保存済み寸法を現在の範囲へ寄せる
		if (!TMS_AL.ScreenMain._data?.settings.rememberWindowSizeOnLaunch) {
			await TMS_AL.ScreenModalSettings.NormalizeStoredWindowSize();
		}
		TMS_AL.ScreenModalSettings.LoadForm();
		TMS_AL.ScreenModalSettings.Show();
	},

	/**
	 * 設定メタ情報を読み込む
	 * @returns {Promise<void>}
	 */
	LoadMeta: async function () {
		// 実行中の保存先とポータブル判定。画面を開くたびに取り直す
		const CONFIG = await window.launcherApi.GetConfig();
		// 各項目の既定値。リセットの書き戻し先
		const DEFAULT_SETTINGS = await window.launcherApi.GetDefaultSettings();
		// サイズ制限を取るペイン数。未設定は 1
		const PANE_COUNT = TMS_AL.ScreenMain._data?.settings.paneCount ?? 1;
		// そのペイン数での幅と高さの範囲。単位は px
		const WINDOW_LIMITS = await window.launcherApi.GetWindowLimits(PANE_COUNT);

		TMS_AL.ScreenModalSettings._dataDir = CONFIG.dataDir;
		TMS_AL.ScreenModalSettings._defaultDataDir = CONFIG.defaultDataDir;
		TMS_AL.ScreenModalSettings._isPortable = CONFIG.isPortable === true;
		TMS_AL.ScreenModalSettings._defaultSettings = DEFAULT_SETTINGS;
		TMS_AL.ScreenModalSettings._windowLimits = WINDOW_LIMITS;
		TMS_AL.ScreenModalSettings.UpdateDataDirSectionVisibility();
	},

	/**
	 * ウィンドウサイズ制限を再取得する
	 * @returns {Promise<void>}
	 */
	RefreshWindowLimits: async function () {
		// 現在のペイン数。未設定は 1。ペイン数で下限と上限が変わる
		const PANE_COUNT = TMS_AL.ScreenMain._data?.settings.paneCount ?? 1;

		TMS_AL.ScreenModalSettings._windowLimits = await window.launcherApi.GetWindowLimits(PANE_COUNT);
	},

	/**
	 * ウィンドウサイズ入力欄の min/max を更新する
	 */
	UpdateWindowSizeInputLimits: function () {
		// 現在の幅と高さの範囲。単位は px
		const LIMITS = TMS_AL.ScreenModalSettings._windowLimits;
		// 幅の入力欄。input でないときは min/max を書けない
		const WIDTH_EL = document.getElementById('tmsAlSettingsWindowWidth');
		// 高さの入力欄。input でないときは min/max を書けない
		const HEIGHT_EL = document.getElementById('tmsAlSettingsWindowHeight');

		// 幅欄が数値入力のときだけ下限と上限を付ける
		if (WIDTH_EL instanceof HTMLInputElement) {
			WIDTH_EL.min = String(LIMITS.minWidth);
			WIDTH_EL.max = String(LIMITS.maxWidth);
		}

		// 高さ欄が数値入力のときだけ下限と上限を付ける
		if (HEIGHT_EL instanceof HTMLInputElement) {
			HEIGHT_EL.min = String(LIMITS.minHeight);
			HEIGHT_EL.max = String(LIMITS.maxHeight);
		}
	},

	/**
	 * 保存済みウィンドウサイズが範囲外なら補正する
	 * @returns {Promise<void>}
	 */
	NormalizeStoredWindowSize: async function () {
		// 表示中の保存データ。未読込なら補正できない
		const DATA = TMS_AL.ScreenMain._data;

		// 保存データが無いときは何もしない
		if (!DATA) {
			return;
		}

		// 補正に使う範囲。単位は px
		const LIMITS = TMS_AL.ScreenModalSettings._windowLimits;
		// 範囲へ寄せた幅。単位は px
		const WIDTH = Math.min(LIMITS.maxWidth, Math.max(LIMITS.minWidth, DATA.settings.window.width));
		// 範囲へ寄せた高さ。単位は px
		const HEIGHT = Math.min(LIMITS.maxHeight, Math.max(LIMITS.minHeight, DATA.settings.window.height));

		// 幅と高さがどちらも保存値と同じときは書き戻さない。どちらかが違うと下で保存する
		if (WIDTH === DATA.settings.window.width && HEIGHT === DATA.settings.window.height) {
			return;
		}

		DATA.settings.window.width = WIDTH;
		DATA.settings.window.height = HEIGHT;

		await TMS_AL.ScreenMain.SaveData(true);
		await window.launcherApi.SetWindowSize(WIDTH, HEIGHT);
		TMS_AL_COMMON.Ui.ShowToast('範囲外のウィンドウサイズを補正しました。', 'warn');
	},

	/**
	 * フォームに現在値を反映する
	 */
	LoadForm: function () {
		// 表示中の保存データ。未読込ならフォームを埋められない
		const DATA = TMS_AL.ScreenMain._data;

		// 保存データが無いときは何もしない
		if (!DATA) {
			return;
		}

		// グループ開閉の初期値。select でないときは値を入れない
		const TOGGLE_EL = document.getElementById('tmsAlSettingsToggleInitial');
		// 幅の入力欄。単位は px
		const WIDTH_EL = document.getElementById('tmsAlSettingsWindowWidth');
		// 高さの入力欄。単位は px
		const HEIGHT_EL = document.getElementById('tmsAlSettingsWindowHeight');
		// 外観。system / dark / light
		const APPEARANCE_EL = document.getElementById('tmsAlSettingsAppearance');
		// 起動後にランチャーを残すか最小化か終了か
		const LAUNCH_EL = document.getElementById('tmsAlSettingsLaunchBehavior');
		// データ保存先のパス欄。ポータブル版では非表示のまま値だけ入れる
		const DATA_DIR_EL = document.getElementById('tmsAlSettingsDataDir');
		// 起動時にウィンドウサイズを覚えるチェック
		const REMEMBER_EL = document.getElementById('tmsAlSettingsRememberWindowSize');
		// ペイン数。未設定の保存値は 1 として表示する
		const PANE_COUNT_EL = document.getElementById('tmsAlSettingsPaneCount');
		// 未分類グループの配置先。未設定は左
		const UNCATEGORIZED_EL = document.getElementById('tmsAlSettingsUncategorizedPane');

		// 開閉初期値が select のときだけ保存値を選ぶ
		if (TOGGLE_EL instanceof HTMLSelectElement) {
			TOGGLE_EL.value = DATA.settings.toggleInitialState;
		}

		// チェックボックスのときだけ、覚える設定のオンオフを合わせる
		if (REMEMBER_EL instanceof HTMLInputElement) {
			REMEMBER_EL.checked = DATA.settings.rememberWindowSizeOnLaunch;
		}

		// ペイン数の select のときだけ 1 / 2 / 3 を選ぶ
		if (PANE_COUNT_EL instanceof HTMLSelectElement) {
			PANE_COUNT_EL.value = String(DATA.settings.paneCount ?? 1);
		}

		// 未分類ペインの select のときだけ配置先を選ぶ。未設定は左
		if (UNCATEGORIZED_EL instanceof HTMLSelectElement) {
			UNCATEGORIZED_EL.value = DATA.settings.uncategorizedPane ?? 'left';
		}

		TMS_AL.ScreenModalSettings.UpdateWindowSizeSectionVisibility();
		TMS_AL.ScreenModalSettings.UpdateUncategorizedPaneSectionVisibility();
		TMS_AL.ScreenModalSettings.UpdateUncategorizedPaneOptions();

		// 幅欄が数値入力のときだけ保存値を文字列で入れる
		if (WIDTH_EL instanceof HTMLInputElement) {
			WIDTH_EL.value = String(DATA.settings.window.width);
		}

		// 高さ欄が数値入力のときだけ保存値を文字列で入れる
		if (HEIGHT_EL instanceof HTMLInputElement) {
			HEIGHT_EL.value = String(DATA.settings.window.height);
		}

		TMS_AL.ScreenModalSettings.UpdateWindowSizeInputLimits();

		// 外観が select のときだけ保存値を選ぶ
		if (APPEARANCE_EL instanceof HTMLSelectElement) {
			APPEARANCE_EL.value = DATA.settings.appearance;
		}

		// 起動後動作が select のときだけ保存値を選ぶ
		if (LAUNCH_EL instanceof HTMLSelectElement) {
			LAUNCH_EL.value = DATA.settings.launchBehavior;
		}

		// 保存先欄が入力要素のときだけ現在のパスを表示する
		if (DATA_DIR_EL instanceof HTMLInputElement) {
			DATA_DIR_EL.value = TMS_AL.ScreenModalSettings._dataDir;
		}
	},

	/**
	 * ウィンドウサイズセクションの表示を切り替える
	 */
	UpdateWindowSizeSectionVisibility: function () {
		// 表示中の保存データ。未読込なら表示を切り替えられない
		const DATA = TMS_AL.ScreenMain._data;
		// 幅と高さのセクション。無いときは何もしない
		const SECTION = document.getElementById('tmsAlSettingsWindowSizeSection');

		// セクションか保存データが無いと表示を切り替えられない。どちらか欠けると何もしない
		if (!SECTION || !DATA) {
			return;
		}

		SECTION.hidden = DATA.settings.rememberWindowSizeOnLaunch;
	},

	/**
	 * ポータブル版ではデータ保存先 UI を非表示にする
	 */
	UpdateDataDirSectionVisibility: function () {
		// 保存先の行。無いときは表示を切り替えられない
		const ROW = document.getElementById('tmsAlSettingsDataDirRow');

		// 行が無いときは何もしない
		if (!ROW) {
			return;
		}

		ROW.hidden = TMS_AL.ScreenModalSettings._isPortable;
	},

	/**
	 * 未分類ペイン設定セクションの表示を切り替える
	 */
	UpdateUncategorizedPaneSectionVisibility: function () {
		// 表示中の保存データ。フォームの select が無いときのフォールバックに使う
		const DATA = TMS_AL.ScreenMain._data;
		// 未分類ペインのセクション。無いときは何もしない
		const SECTION = document.getElementById('tmsAlSettingsUncategorizedPaneSection');
		// ペイン数の select。無いときは保存値で判定する
		const PANE_COUNT_EL = document.getElementById('tmsAlSettingsPaneCount');

		// セクションが無いときは表示を切り替えられない
		if (!SECTION) {
			return;
		}

		// 画面上のペイン数。select が無いときは保存値、それも無ければ 1
		const PANE_COUNT = PANE_COUNT_EL instanceof HTMLSelectElement ? Number(PANE_COUNT_EL.value) : (DATA?.settings.paneCount ?? 1);

		SECTION.hidden = PANE_COUNT <= 1;
	},

	/**
	 * 未分類ペイン選択肢をペイン数に合わせて更新する
	 */
	UpdateUncategorizedPaneOptions: function () {
		// ペイン数の select。無いと選択肢を合わせられない
		const PANE_COUNT_EL = document.getElementById('tmsAlSettingsPaneCount');
		// 未分類の配置先。無いと選択を戻せない
		const UNCATEGORIZED_EL = document.getElementById('tmsAlSettingsUncategorizedPane');

		// どちらかが select でないと選択肢を更新できない
		if (!(PANE_COUNT_EL instanceof HTMLSelectElement) || !(UNCATEGORIZED_EL instanceof HTMLSelectElement)) {
			return;
		}

		// 2 または 3 以外は 1 ペインとして扱う
		const PANE_COUNT = Number(PANE_COUNT_EL.value) === 3 ? 3 : Number(PANE_COUNT_EL.value) === 2 ? 2 : 1;
		// 中央ペインの option。マークが無いときは中央を隠せない
		const CENTER_OPT = UNCATEGORIZED_EL.querySelector('[data-pane-option="center"]');

		// 中央の option があるときだけ、3 ペイン未満では隠す
		if (CENTER_OPT instanceof HTMLOptionElement) {
			CENTER_OPT.hidden = PANE_COUNT < 3;
		}

		// ペイン数が 3 未満であり、かつ未分類が中央のとき左へ戻す。どちらか欠けると選択を残す
		if (PANE_COUNT < 3 && UNCATEGORIZED_EL.value === 'center') {
			UNCATEGORIZED_EL.value = 'left';
		}
	},

	/**
	 * トグルスイッチの値を取得する
	 * @param {string} id 要素ID
	 * @param {boolean} fallback フォールバック値
	 * @returns {boolean} 値
	 */
	ReadCheckboxValue: function (id, fallback) {
		// 読む要素。checkbox でないときは fallback を返す
		const EL = document.getElementById(id);

		// 入力要素でない、または checkbox でないときは fallback。どちらか一方で足りる
		if (!(EL instanceof HTMLInputElement) || EL.type !== 'checkbox') {
			return fallback;
		}

		return EL.checked;
	},

	/**
	 * モーダルを表示する
	 */
	Show: function () {
		// 設定モーダル。無いときは表示できない
		const MODAL = document.getElementById('tmsAlModalSettings');

		// モーダルがあるときだけ表示する
		if (MODAL) {
			MODAL.hidden = false;
		}
	},

	/**
	 * 未反映の dataDir 入力を適用する
	 * @returns {Promise<void>}
	 */
	FlushPendingDataDirChange: async function () {
		// ポータブル版は保存先を変えられないので、未反映の入力も捨てる
		if (TMS_AL.ScreenModalSettings._isPortable) {
			return;
		}

		// 保存先の入力欄。input でないときは未反映分が無い
		const DATA_DIR_EL = document.getElementById('tmsAlSettingsDataDir');

		// 入力欄でないときは移行しない
		if (!(DATA_DIR_EL instanceof HTMLInputElement)) {
			return;
		}

		// 前後空白を除いた入力パス。空、または現在と同じなら移行しない
		const NEW_DIR = DATA_DIR_EL.value.trim();

		// 空、または現在の保存先と同じときは移行しない。どちらか一方で足りる
		if (TMS_AL_COMMON.Funcs.IsEmpty(NEW_DIR) || NEW_DIR === TMS_AL.ScreenModalSettings._dataDir) {
			return;
		}

		await TMS_AL.ScreenModalSettings.ApplyDataDirChange();
	},

	/**
	 * 更新を手動確認する
	 * @returns {Promise<void>}
	 */
	CheckForUpdates: async function () {
		// 更新確認ボタン。連打を止めるため、あるときだけ無効にする
		const BTN = document.getElementById('tmsAlBtnSettingsCheckUpdate');

		// ボタンであるときだけ確認中は押せなくする
		if (BTN instanceof HTMLButtonElement) {
			BTN.disabled = true;
		}

		try {
			// 確認結果。開発版、最新、更新あり、失敗で分岐する
			const RESULT = await window.launcherApi.CheckForUpdates();

			// パッケージされていない開発起動では更新確認できない
			if (RESULT.status === 'not-packaged') {
				TMS_AL_COMMON.Ui.ShowToast('開発版では更新確認できません。', 'warn');
				return;
			}

			// 公開済みの新しい版が無い
			if (RESULT.status === 'not-available') {
				TMS_AL_COMMON.Ui.ShowToast('最新バージョンです。', 'info');
				return;
			}

			// 新しい版がある
			if (RESULT.status === 'available') {
				// ポータブル版は自動ダウンロードせず、公式ページからの ZIP 取得を案内する
				if (RESULT.mode === 'portable') {
					TMS_AL_COMMON.Ui.ShowToast(`新しいバージョン v${RESULT.version ?? ''} が見つかりました。公式ページからポータブル ZIP 版をダウンロードしてください。`, 'info');
					return;
				}

				TMS_AL_COMMON.Ui.ShowToast(`新しいバージョン v${RESULT.version ?? ''} が見つかりました。ダウンロードを開始します。`, 'info');
				return;
			}

			// 失敗ステータスはこの関数では追加のトーストを出さない
			if (RESULT.status === 'error') {
				return;
			}
		} catch (error) {
			TMS_AL_COMMON.Ui.ShowToast(`更新確認に失敗しました: ${error instanceof Error ? error.message : String(error)}`, 'error');
		} finally {
			// ボタンであるときだけ、成功でも失敗でも再び押せるようにする
			if (BTN instanceof HTMLButtonElement) {
				BTN.disabled = false;
			}
		}
	},

	/**
	 * モーダルを閉じる
	 * @returns {Promise<void>}
	 */
	Close: async function () {
		await TMS_AL.ScreenModalSettings.FlushPendingDataDirChange();

		// 設定モーダル。無いときは非表示にできない
		const MODAL = document.getElementById('tmsAlModalSettings');

		// モーダルがあるときだけ隠す
		if (MODAL) {
			MODAL.hidden = true;
		}
	},

	/**
	 * 設定反映をデバウンスする
	 */
	ScheduleApply: function () {
		// 前回の待機が残っているときだけ取り消す。連続変更では最後の 1 回だけ反映する
		if (TMS_AL.ScreenModalSettings._applyTimer) {
			clearTimeout(TMS_AL.ScreenModalSettings._applyTimer);
		}

		TMS_AL.ScreenModalSettings._applyTimer = setTimeout(() => {
			TMS_AL.ScreenModalSettings.ApplySettings();
		}, 300);
	},

	/**
	 * 数値入力を取得する
	 * @param {string} id 要素ID
	 * @param {number} fallback フォールバック値
	 * @returns {number} 数値
	 */
	ReadNumberInput: function (id, fallback) {
		// 数値欄。input でないときは fallback
		const EL = document.getElementById(id);

		// 数値入力でないときは fallback
		if (!(EL instanceof HTMLInputElement)) {
			return fallback;
		}

		// 欄の数値。空や不正な文字列は NaN になり fallback へ落とす
		const VALUE = Number(EL.value);

		return Number.isFinite(VALUE) ? VALUE : fallback;
	},

	/**
	 * ウィンドウサイズ入力値を検証・丸める
	 * @param {string} id 要素ID
	 * @param {number} fallback フォールバック値
	 * @returns {{ raw: number; clamped: number; isValid: boolean }} 検証結果
	 */
	ReadWindowSizeInput: function (id, fallback) {
		// 欄の数値。読めないときは fallback。単位は px
		const RAW = TMS_AL.ScreenModalSettings.ReadNumberInput(id, fallback);
		// 幅と高さの許容範囲。単位は px
		const LIMITS = TMS_AL.ScreenModalSettings._windowLimits;
		// 幅欄かどうか。高さ欄は別の下限と上限を使う
		const IS_WIDTH = id === 'tmsAlSettingsWindowWidth';
		// この欄の下限。単位は px
		const MIN = IS_WIDTH ? LIMITS.minWidth : LIMITS.minHeight;
		// この欄の上限。単位は px
		const MAX = IS_WIDTH ? LIMITS.maxWidth : LIMITS.maxHeight;
		// 範囲へ寄せた値。単位は px。範囲外でも保存にはこれを使う
		const CLAMPED = Math.min(MAX, Math.max(MIN, RAW));

		return {
			// 欄に入っていた数値。不正なときは fallback が入っている
			raw: RAW,
			// 下限と上限の内側へ寄せた値。単位は px
			clamped: CLAMPED,
			// 有限値であり、かつ下限以上、かつ上限以下。どれか欠けると警告対象
			isValid: Number.isFinite(RAW) && RAW >= MIN && RAW <= MAX
		};
	},

	/**
	 * 現在表示中のウィンドウサイズを設定する
	 * @returns {Promise<void>}
	 */
	UseCurrentWindowSize: async function () {
		// いまのウィンドウ寸法。取れないときは null で、入力欄を変えない
		const SIZE = await window.launcherApi.GetWindowSize();

		// 寸法を読めないときは反映しない
		if (!SIZE) {
			return;
		}

		// 幅の入力欄。単位は px
		const WIDTH_EL = document.getElementById('tmsAlSettingsWindowWidth');
		// 高さの入力欄。単位は px
		const HEIGHT_EL = document.getElementById('tmsAlSettingsWindowHeight');

		// 幅欄が数値入力のときだけ現在の幅を入れる
		if (WIDTH_EL instanceof HTMLInputElement) {
			WIDTH_EL.value = String(SIZE.width);
		}

		// 高さ欄が数値入力のときだけ現在の高さを入れる
		if (HEIGHT_EL instanceof HTMLInputElement) {
			HEIGHT_EL.value = String(SIZE.height);
		}

		await TMS_AL.ScreenModalSettings.ApplySettings();
	},

	/**
	 * select 値を取得する
	 * @param {string} id 要素ID
	 * @param {string} fallback フォールバック値
	 * @returns {string} 値
	 */
	ReadSelectValue: function (id, fallback) {
		// 読む select。select でない、または値が空なら fallback
		const EL = document.getElementById(id);

		// select でないときは fallback
		if (!(EL instanceof HTMLSelectElement)) {
			return fallback;
		}

		return EL.value || fallback;
	},

	/**
	 * 設定を読み取って反映する
	 * @returns {Promise<void>}
	 */
	ApplySettings: async function () {
		// 表示中の保存データ。未読込なら反映できない
		const DATA = TMS_AL.ScreenMain._data;

		// 保存データが無い、または反映の途中なら再入しない。どちらか一方で足りる
		if (!DATA || TMS_AL.ScreenModalSettings._isApplying) {
			return;
		}

		TMS_AL.ScreenModalSettings._isApplying = true;

		try {
			// 反映前の値。変わった項目だけ後続の適用に使う
			const PREVIOUS = {
				// 変更前の開閉初期値
				toggleInitialState: DATA.settings.toggleInitialState,
				// 変更前の幅。単位は px
				windowWidth: DATA.settings.window.width,
				// 変更前の高さ。単位は px
				windowHeight: DATA.settings.window.height,
				// 変更前の外観
				appearance: DATA.settings.appearance,
				// 変更前の起動後動作
				launchBehavior: DATA.settings.launchBehavior,
				// 変更前の、起動時にサイズを覚えるか
				rememberWindowSizeOnLaunch: DATA.settings.rememberWindowSizeOnLaunch,
				// 変更前のペイン数
				paneCount: DATA.settings.paneCount,
				// 変更前の未分類ペイン
				uncategorizedPane: DATA.settings.uncategorizedPane
			};

			DATA.settings.toggleInitialState = /** @type {'expandAll' | 'collapseAll'} */ (TMS_AL.ScreenModalSettings.ReadSelectValue('tmsAlSettingsToggleInitial', PREVIOUS.toggleInitialState));
			DATA.settings.rememberWindowSizeOnLaunch = TMS_AL.ScreenModalSettings.ReadCheckboxValue('tmsAlSettingsRememberWindowSize', PREVIOUS.rememberWindowSizeOnLaunch);
			// 欄のペイン数。2 と 3 以外は 1 にする
			const PANE_COUNT_VALUE = Number(TMS_AL.ScreenModalSettings.ReadSelectValue('tmsAlSettingsPaneCount', String(PREVIOUS.paneCount)));
			DATA.settings.paneCount = PANE_COUNT_VALUE === 2 || PANE_COUNT_VALUE === 3 ? PANE_COUNT_VALUE : 1;
			DATA.settings.uncategorizedPane = /** @type {'left' | 'center' | 'right'} */ (TMS_AL.ScreenModalSettings.ReadSelectValue('tmsAlSettingsUncategorizedPane', PREVIOUS.uncategorizedPane));

			// 起動時にサイズを覚えないときだけ、幅と高さを入力値で更新する
			if (!DATA.settings.rememberWindowSizeOnLaunch) {
				// 警告文に出す範囲。単位は px
				const LIMITS = TMS_AL.ScreenModalSettings._windowLimits;
				// 幅の検証結果。範囲外でも clamped は保存する
				const WIDTH_INPUT = TMS_AL.ScreenModalSettings.ReadWindowSizeInput('tmsAlSettingsWindowWidth', PREVIOUS.windowWidth);
				// 高さの検証結果。範囲外でも clamped は保存する
				const HEIGHT_INPUT = TMS_AL.ScreenModalSettings.ReadWindowSizeInput('tmsAlSettingsWindowHeight', PREVIOUS.windowHeight);

				// 幅か高さが範囲外。どちらか一方でも警告する
				if (!WIDTH_INPUT.isValid || !HEIGHT_INPUT.isValid) {
					TMS_AL_COMMON.Ui.ShowToast(`ウィンドウサイズは ${LIMITS.minWidth}～${LIMITS.maxWidth} × ${LIMITS.minHeight}～${LIMITS.maxHeight} の範囲で指定してください。`, 'warn');
				}

				DATA.settings.window.width = WIDTH_INPUT.clamped;
				DATA.settings.window.height = HEIGHT_INPUT.clamped;
			}

			DATA.settings.appearance = /** @type {'system' | 'dark' | 'light'} */ (TMS_AL.ScreenModalSettings.ReadSelectValue('tmsAlSettingsAppearance', PREVIOUS.appearance));
			DATA.settings.launchBehavior = /** @type {'stay' | 'minimize' | 'close'} */ (TMS_AL.ScreenModalSettings.ReadSelectValue('tmsAlSettingsLaunchBehavior', PREVIOUS.launchBehavior));

			TMS_AL.ScreenModalSettings.LoadForm();

			// 保存の成否。失敗時はテーマもレイアウトも変えない
			const SAVED = await TMS_AL.ScreenMain.SaveData(true);

			// 保存できないときは画面側の適用へ進まない
			if (!SAVED) {
				return;
			}

			// 外観が変わったときだけテーマを適用する
			if (DATA.settings.appearance !== PREVIOUS.appearance) {
				await window.launcherApi.ApplyTheme(DATA.settings.appearance);
				await TMS_AL.Theme.Apply(DATA.settings.appearance);
			}

			// ペイン数が変わったときだけレイアウトと、寸法の範囲を取り直す
			if (DATA.settings.paneCount !== PREVIOUS.paneCount) {
				await window.launcherApi.ApplyLayoutSettings(DATA.settings.paneCount);
				await TMS_AL.ScreenModalSettings.RefreshWindowLimits();
				TMS_AL.ScreenModalSettings.UpdateWindowSizeInputLimits();
			}

			// サイズを覚えない設定であり、かつ幅か高さが変わったときだけリサイズする。覚えているときは入らない
			if (!DATA.settings.rememberWindowSizeOnLaunch && (DATA.settings.window.width !== PREVIOUS.windowWidth || DATA.settings.window.height !== PREVIOUS.windowHeight)) {
				await window.launcherApi.SetWindowSize(DATA.settings.window.width, DATA.settings.window.height);
			}

			// 開閉初期値、ペイン数、未分類ペインのどれかが変わったとき一覧を描き直す
			if (DATA.settings.toggleInitialState !== PREVIOUS.toggleInitialState || DATA.settings.paneCount !== PREVIOUS.paneCount || DATA.settings.uncategorizedPane !== PREVIOUS.uncategorizedPane) {
				// 開閉の初期値そのものが変わったときだけ、保存済みの開閉状態を捨てて初期値で作り直す
				if (DATA.settings.toggleInitialState !== PREVIOUS.toggleInitialState) {
					DATA.settings.groupExpandedStates = {};
					TMS_AL.ScreenMain.InitGroupExpandedState({
						// 保存済みの開閉を捨て、新しい初期値だけで作り直す
						clearSaved: true
					});
				}

				await TMS_AL.ScreenMain.Render();
			}
		} finally {
			TMS_AL.ScreenModalSettings._isApplying = false;
		}
	},

	/**
	 * dataDir 変更を反映する
	 * @returns {Promise<void>}
	 */
	ApplyDataDirChange: async function () {
		// ポータブル版は保存先を exe 隣に固定する
		if (TMS_AL.ScreenModalSettings._isPortable) {
			return;
		}

		// 保存先の入力欄。input でないときは移行できない
		const DATA_DIR_EL = document.getElementById('tmsAlSettingsDataDir');

		// 入力欄でないときは何もしない
		if (!(DATA_DIR_EL instanceof HTMLInputElement)) {
			return;
		}

		// 前後空白を除いた移行先。空、または現在と同じなら欄を現在値へ戻す
		const NEW_DIR = DATA_DIR_EL.value.trim();

		// 空、または現在の保存先と同じときは移行せず欄を戻す。どちらか一方で足りる
		if (TMS_AL_COMMON.Funcs.IsEmpty(NEW_DIR) || NEW_DIR === TMS_AL.ScreenModalSettings._dataDir) {
			DATA_DIR_EL.value = TMS_AL.ScreenModalSettings._dataDir;
			return;
		}

		// 移行結果。失敗時は error に理由が入る
		const RESULT = await window.launcherApi.MigrateDataDir(NEW_DIR);

		// 移行できなかったときは欄を元のパスへ戻して理由を出す
		if (!RESULT.success) {
			DATA_DIR_EL.value = TMS_AL.ScreenModalSettings._dataDir;
			TMS_AL_COMMON.Ui.ShowToast(`データ保存先の変更に失敗しました: ${RESULT.error ?? ''}`, 'error');
			return;
		}

		TMS_AL.ScreenModalSettings._dataDir = RESULT.dataDir ?? NEW_DIR;
		DATA_DIR_EL.value = TMS_AL.ScreenModalSettings._dataDir;

		// 移行先から読み直したデータ。失敗時は画面の一覧は差し替えない
		const LOAD_RESULT = await window.launcherApi.LoadData();

		// 読み込みが成功し、かつデータがあるときだけ画面を差し替える。どちらか欠けると保存先変更の通知だけ出す
		if (LOAD_RESULT.success && LOAD_RESULT.data) {
			TMS_AL.ScreenMain._data = LOAD_RESULT.data;
			TMS_AL.ScreenMain.InitGroupExpandedState();
			await TMS_AL.Theme.Apply(LOAD_RESULT.data.settings.appearance);
			await TMS_AL.ScreenMain.Render();
		}

		TMS_AL_COMMON.Ui.ShowToast('データ保存先を変更しました。', 'info');
	},

	/**
	 * dataDir 参照ダイアログ
	 * @returns {Promise<void>}
	 */
	BrowseDataDir: async function () {
		// ポータブル版はフォルダ選択も保存先変更もしない
		if (TMS_AL.ScreenModalSettings._isPortable) {
			return;
		}

		// 選んだフォルダ。キャンセル時は空で、保存先を変えない
		const SELECTED = await window.launcherApi.OpenDirectoryDialog();

		// 選択が無いときは入力欄を変えない
		if (!SELECTED) {
			return;
		}

		// 保存先欄。input のときだけ選んだパスを入れてから移行する
		const DATA_DIR_EL = document.getElementById('tmsAlSettingsDataDir');

		// 入力欄であるときだけ選択パスを表示する
		if (DATA_DIR_EL instanceof HTMLInputElement) {
			DATA_DIR_EL.value = SELECTED;
		}

		await TMS_AL.ScreenModalSettings.ApplyDataDirChange();
	},

	/**
	 * 単一項目を既定値に戻す
	 * @param {string} field 項目名
	 * @returns {Promise<void>}
	 */
	ResetField: async function (field) {
		// 既定値。未取得なら戻せない
		const DEFAULTS = TMS_AL.ScreenModalSettings._defaultSettings;
		// 表示中の保存データ。未読込なら戻せない
		const DATA = TMS_AL.ScreenMain._data;

		// 既定値か保存データが無いと戻せない。どちらか欠けると何もしない
		if (!DEFAULTS || !DATA) {
			return;
		}

		switch (field) {
			// 起動時のグループの開閉
			case 'toggleInitialState':
				DATA.settings.toggleInitialState = DEFAULTS.toggleInitialState;
				break;
			// ウィンドウの幅と高さ
			case 'window':
				DATA.settings.window.width = DEFAULTS.window.width;
				DATA.settings.window.height = DEFAULTS.window.height;
				break;
			// 起動時に前回のウィンドウの大きさを使うか
			case 'rememberWindowSizeOnLaunch':
				DATA.settings.rememberWindowSizeOnLaunch = DEFAULTS.rememberWindowSizeOnLaunch;
				break;
			// 列の数
			case 'paneCount':
				DATA.settings.paneCount = DEFAULTS.paneCount;
				break;
			// 未分類グループを置く列
			case 'uncategorizedPane':
				DATA.settings.uncategorizedPane = DEFAULTS.uncategorizedPane;
				break;
			// 外観のテーマ
			case 'appearance':
				DATA.settings.appearance = DEFAULTS.appearance;
				break;
			// アプリを起動した後のランチャーの動き
			case 'launchBehavior':
				DATA.settings.launchBehavior = DEFAULTS.launchBehavior;
				break;
			// データの保存先。既定へ戻す処理は専用の関数で行い、ここで終える
			case 'dataDir':
				await TMS_AL.ScreenModalSettings.ResetDataDir();
				return;
			default:
				return;
		}

		TMS_AL.ScreenModalSettings.LoadForm();
		await TMS_AL.ScreenModalSettings.ApplySettings();
	},

	/**
	 * dataDir を既定値に戻す
	 * @returns {Promise<void>}
	 */
	ResetDataDir: async function () {
		// ポータブル版の保存先は既定へ戻さない
		if (TMS_AL.ScreenModalSettings._isPortable) {
			return;
		}

		// 既定の保存先。現在と同じなら確認も移行もしない
		const DEFAULT_DIR = TMS_AL.ScreenModalSettings._defaultDataDir;

		// すでに既定の場所なら何もしない
		if (DEFAULT_DIR === TMS_AL.ScreenModalSettings._dataDir) {
			return;
		}

		// 確認の結果。キャンセルは false
		const OK = TMS_AL_COMMON.Ui.Confirm(`データ保存先を既定の場所に戻します。\n${DEFAULT_DIR}\n\nよろしいですか？`);

		// キャンセルされたときは保存先を変えない
		if (!OK) {
			return;
		}

		// 保存先欄。input のときだけ既定パスを表示してから移行する
		const DATA_DIR_EL = document.getElementById('tmsAlSettingsDataDir');

		// 入力欄であるときだけ既定パスを入れる
		if (DATA_DIR_EL instanceof HTMLInputElement) {
			DATA_DIR_EL.value = DEFAULT_DIR;
		}

		await TMS_AL.ScreenModalSettings.ApplyDataDirChange();
	},

	/**
	 * すべての設定を既定値に戻す
	 * @returns {Promise<void>}
	 */
	ResetAll: async function () {
		// 既定値。未取得なら戻せない
		const DEFAULTS = TMS_AL.ScreenModalSettings._defaultSettings;
		// 表示中の保存データ。未読込なら戻せない
		const DATA = TMS_AL.ScreenMain._data;

		// 既定値か保存データが無いと戻せない。どちらか欠けると何もしない
		if (!DEFAULTS || !DATA) {
			return;
		}

		// ポータブルでなく、かつ現在の保存先が既定と違うときだけ保存先も戻す。どちらか欠けると設定だけ戻す
		const NEEDS_DATA_DIR_RESET = !TMS_AL.ScreenModalSettings._isPortable && TMS_AL.ScreenModalSettings._dataDir !== TMS_AL.ScreenModalSettings._defaultDataDir;
		// 確認文。保存先も戻るときはその旨を含める
		let message = 'すべての設定を既定値に戻します。よろしいですか？';

		// 保存先も既定へ戻るときだけ、確認文を差し替える
		if (NEEDS_DATA_DIR_RESET) {
			message = 'すべての設定を既定値に戻します。データ保存先も既定の場所に戻ります。よろしいですか？';
		}

		// 確認の結果。キャンセルは false
		const OK = TMS_AL_COMMON.Ui.Confirm(message);

		// キャンセルされたときは設定も保存先も変えない
		if (!OK) {
			return;
		}

		// 設定を既定値へ戻し、画面の入力欄と適用中の設定を揃える
		DATA.settings = structuredClone(DEFAULTS);
		TMS_AL.ScreenModalSettings.LoadForm();
		await TMS_AL.ScreenModalSettings.ApplySettings();

		// 保存先の復帰が必要なときだけ、設定の反映のあとでフォルダを移す
		if (NEEDS_DATA_DIR_RESET) {
			// 保存先欄。input のときだけ既定パスを入れてから移行する
			const DATA_DIR_EL = document.getElementById('tmsAlSettingsDataDir');

			// 入力欄であるときだけ既定パスを表示する
			if (DATA_DIR_EL instanceof HTMLInputElement) {
				DATA_DIR_EL.value = TMS_AL.ScreenModalSettings._defaultDataDir;
			}

			await TMS_AL.ScreenModalSettings.ApplyDataDirChange();
		}
	}
};

TMS_AL.ScreenModalSettings.Init();
