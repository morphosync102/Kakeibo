# 改善バックログ

2026-07-06 のコード調査で洗い出した改善点。優先度順。
着手時は [SPECIFICATION.md](SPECIFICATION.md) と [../AGENTS.md](../AGENTS.md) の不変条件、
GAS 変更を伴う場合は [.agents/skills/kakeibo-gas/SKILL.md](../.agents/skills/kakeibo-gas/SKILL.md) の手順に従うこと。

凡例 — **GASデプロイ**: Apps Script への貼り付け + 新バージョンデプロイが必要か。

## P1 — 明細編集操作の統一(ユーザー報告: 画面によって編集・削除ができない)

現状の対応表は [CODEMAP.md](CODEMAP.md) を参照。ゴールは
「**明細が見えるすべての画面で、タップ → 同じ詳細モーダル → 日付・カテゴリ・金額の変更と削除ができる**」こと。

### 1-1. GAS に `updateTransaction` action を新設(金額変更を可能にする) ✅ 対応済み (2026-07-07)

- 症状: 金額(および店舗名)を変更する手段がどの画面にもない。
- 原因: GAS 側に単一明細の汎用更新 action が存在しない(`gas/コード.js` の doPost 分岐参照)。
- 方針: `updateTransactionDate` と同じ厳密照合方式(MessageId + 変更前日付 + 店舗名 + 変更前金額)で
  1件を特定し、金額・(任意で)店舗名・カテゴリを更新する action を追加。
  成功後 `clearCache(source)`。呼び出し側・`test/gas-*.test.mjs`・SPECIFICATION の API 契約表を同時更新。
- GASデプロイ: **必要**(GAS 先行 → Vercel の順)。

### 1-2. ExpenseDetailModal に金額編集 UI を追加 ✅ 対応済み (2026-07-07)

- 対象: `components/ExpenseDetailModal.tsx`(日付エディタと同じ構成で金額欄 + 保存ボタン)。
- 依存: 1-1 が本番デプロイ済みであること。

### 1-3. カレンダーの日別明細から詳細モーダルを開く ✅ 対応済み (2026-07-07)

- 症状: カレンダー(`components/CalendarView.tsx` の日別明細)は削除しかできない。
- 方針: 明細タップで `ExpenseDetailModal` を開く(Dashboard と同じ `selectedExpense` パターンを再利用)。
  インラインの削除ボタンはモーダル内の削除に置き換え。
- GASデプロイ: 不要(1-2 と同時なら 1-1 に依存)。

### 1-4. 「この1件だけ」のカテゴリ変更オプション ✅ 対応済み (2026-07-07)

- 症状: カテゴリ変更は常に「同一店舗の全明細(両source)+ Config の自動分類ルール」一括で、
  1件だけ変えたいケース(同じ店で用途が違う買い物など)に対応できない。
- 方針: モーダルで「この明細のみ / この店舗すべて」を選択式にする。
  「この明細のみ」は 1-1 の `updateTransaction`(category のみ更新)を利用。
- GASデプロイ: 1-1 に含まれる。

### 1-5. `deleteTransaction` を厳密照合へ移行(既知制約の解消) ✅ 対応済み (2026-07-07, id のみは旧クライアント互換で先頭一致)

- 症状: MessageId の先頭一致で1件削除するため、同一メール由来の複数明細がある場合に
  意図しない行を消す可能性がある(AGENTS.md / SPECIFICATION.md 記載の既知制約)。
- 方針: `updateTransactionDate` と同じ照合(id + date + merchant + amount)へ移行。
  呼び出し側(`ExpenseDetailModal.tsx`、`CalendarView.tsx`)と GAS を**同時に**変更する。
- GASデプロイ: **必要**。

## P1 — 体感速度(ユーザー報告: レスポンスが遅い)

根本原因は GAS Web App のレイテンシ(コールド時 1〜3 秒)+ 書き込み後キャッシュ無効化による
コールドリード。GAS を残す前提では「GAS を待たせない UI」にするのが効果的。

### 2-1. 固定費一覧のキャッシュバスター除去 ✅ 対応済み (2026-07-07)

- 症状: 管理画面の固定費タブを開くたびに数秒待つ。
- 原因: `components/ManageView.tsx` の `fetchFixedCosts` が `t=${Date.now()}` を付けるため
  Next.js の fetch キャッシュ(URLキー)が毎回ミスし、常に GAS 直行になる。
- 方針: `t` パラメータを除去し、`app/api/expenses/route.ts` で固定費 GET に `fixedCosts` タグを付与。
  `addFixedCost` / `deleteFixedCost` の POST 成功後に `revalidateTag('fixedCosts')`。
- GASデプロイ: 不要。**最も低リスクで効果が分かりやすい**。

### 2-2. 書き込み操作の楽観的更新 ✅ 対応済み (2026-07-07)

- 症状: 削除・日付変更・追加のたびに全明細を GAS から再取得し、完了まで待たされる。
- 原因: 各ハンドラが成功後に `refresh()`(全件再取得)を呼ぶだけで、ローカル state を即時更新しない。
- 方針: `hooks/useExpenses.ts` に楽観的更新用のミューテーション関数
  (例: `removeLocal(expense)` / `updateLocal(expense)`)を追加し、
  UI は即時反映 → バックグラウンドで再取得・失敗時ロールバック。
- GASデプロイ: 不要。

### 2-3. `alert()` / `confirm()` を非ブロッキング UI へ置換 ✅ 対応済み (2026-07-07, sonner)

- 症状: 操作のたびにブラウザダイアログで全体がブロックされ、遅く感じる。
- 対象: `ExpenseDetailModal.tsx`、`CalendarView.tsx`、`ManageView.tsx`。
- 方針: トースト(成功/失敗)+ 破壊的操作は Undo 付きトーストまたはモーダル内確認に置換。
- GASデプロイ: 不要。

### 2-4. POST レスポンスで更新後データを返す ⏸️ 見送り (2026-07-07)

- 方針: GAS の書き込み action が更新後の明細一覧(または差分)を返せば、
  書き込み後の再取得(コールドリード)を丸ごと省略できる。2-2 で体感が十分なら不要。
- GASデプロイ: **必要**。
- **見送り理由**: 2-2 の楽観的更新により、この案が解決するはずだった「書き込み後の待ち時間」は
  体感上ゼロになった(再取得はユーザーが気づかない裏で走る)。一方で実装には GAS の全書き込み
  action・Next.js プロキシ・クライアントの3層でレスポンス契約の変更が必要で、返却データと
  キャッシュの不整合リスクも伴う。知覚できない裏処理の削減に見合わないと判断。
  バックグラウンド再取得が別の理由(GAS 実行クォータ、通信量など)で問題化したら再検討する。

## P2 — コード品質

### 3-1. カテゴリ定数の集約 ✅ 対応済み (2026-07-07)

- 症状: 支出カテゴリのリストが `Dashboard.tsx` / `ExpenseDetailModal.tsx` / `ManageView.tsx` に
  三重複(収入カテゴリは ManageView のみ)。カテゴリ追加時に同期漏れしやすい。
- 方針: `lib/categories.ts` に集約して各コンポーネントから import。

### 3-2. `fetchExpenses` のエラー握りつぶし ✅ 対応済み (2026-07-07)

- 症状: `lib/api.ts` がエラー時に `[]` を返すため、通信失敗が「データ0件」と区別できない。
  `useExpenses` のバックグラウンド更新経由で localStorage キャッシュが空配列で上書きされる恐れもある。
- 方針: エラーは throw し、`useExpenses` 側で「キャッシュ維持 + エラー表示」に分岐。

### 3-3. `isYahoo` とテーマ判定の混線解消 ✅ 対応済み (2026-07-07)

- 症状: `ManageView.tsx` が「ダークモード = yahoo」とみなしており、source 判定とテーマ判定が混線。
- 方針: source とテーマを独立した prop として扱う(他コンポーネントと同じ形に揃える)。

### 3-4. CalendarView の集計メモ化 ✅ 対応済み (2026-07-07)

- 症状: 月間サマリーと 42 日分のセルが毎レンダーで `expenses` 全件を複数回 filter する。
- 方針: 日別集計を `useMemo` で `Map<日付, {income, expense}>` に前計算。データ量が増えるまでは軽微。

## P3 — その他

- テスト拡充: カテゴリ変更・削除フロー ✅ 対応済み (2026-07-07,
  `test/edit-actions-consistency.test.mjs`・`test/gas-transaction-update.test.mjs`)
- ローディング統一 ✅ 対応済み (2026-07-07, CalendarView / ManageView にスケルトン追加)
- Next.js 16 の新キャッシュ機構(cacheComponents 等)の活用 ⏸️ 見送り (2026-07-07)
  - **見送り理由**: 全画面がクライアントコンポーネントで、データ層には既にタグ付き fetch
    キャッシュ(1時間+書き込み時無効化)がある。cacheComponents はサーバーレンダリングされる
    コンテンツ向けの仕組みで、恩恵を受けるにはサーバーコンポーネント中心への作り直しが必要。
    遅さの根本原因は GAS のレイテンシであり、作り直しても速くならないため見送り。

## 2026-11-07 追加調査

GAS・API層と画面層を分けてコード調査した結果。優先度は「データ消失・誤操作・セキュリティ > 体感速度 > UX > 品質」。
各項目は実コードで確認済み(5-1 の Next.js 挙動のみ実機確認が必要)。

### P0 — セキュリティ・データ整合性

#### 4-1. GAS Web App に認証がない ✅ 対応済み (2026-11-07、素通し削除は 2026-12-09)
- 対象: `gas/コード.js` の `doGet` / `doPost`、`app/api/expenses/route.ts`。
- 症状: GAS の URL を知っていれば、Vercel のログインを経由せず全明細の取得・削除・カテゴリ一括変更ができる。
- 方針: Script Properties に共有シークレットを置き、プロキシが本文/クエリで送り、GAS 入口で照合する。
  移行は「未設定なら素通し」でGASデプロイ → Vercel に設定 → 照合必須化。
- 対応 (2026-11-07): GAS は Script Property `PROXY_SECRET` が設定されていれば doGet(クエリ `key`)/doPost(本文 `key`)を
  SHA-256 ダイジェストの定数時間比較で照合し、不一致・欠落は `{error:'Unauthorized'}`(LINE webhook は対象外、読み書き不可)。
  プロキシは `GAS_PROXY_SECRET` があれば `key` を付与し、クライアントの `key` は除去、キャッシュキー・ログ・応答に含めない。
  手順は SPECIFICATION「プロキシ認証(GAS)」。
- ✅ 対応済み (2026-12-09): GAS は `PROXY_SECRET` 未設定なら全要求を `Unauthorized`(LINE webhook・`ingestEmail` は対象外)、
  プロキシ(`/api/expenses`・`/api/auth/*`・起こし用 GET)も `GAS_PROXY_SECRET` 未設定なら GAS を呼ばずに 503 / `NotConfigured`。
  将来的には一覧取得も doPost のアクションにして、秘密値を URL(GET クエリ)から完全に外す。
- GASデプロイ: **必要**(Vercel 環境変数も)。

#### 4-2. 明細一覧のキャッシュが 100KB 上限で失敗すると doGet 全体が落ちる(潜在) ✅ 対応済み (2026-11-07)
- 対応 (2026-11-07): `putAll` でチャンク分割保存(`<key>_<gen>_chunks` + `<key>_<gen>_N`)、欠けたらミス扱い、保存失敗は try/catch でログのみ。sourceごとの世代トークン(`kakeibo_<src>_gen`)を `clearCache` で更新し、doGet は読み込み前に取得した世代が保存直前も同じときだけ保存する(書き込み前に読み始めた古い一覧が残るレースと、異なる世代のチャンク混在を防止)。`clearCache` は世代更新前に `SpreadsheetApp.flush()` し、例外を投げない(書き込み成功後の無効化失敗はログ+現世代チャンク削除で代替し、書き込みは success を返す)。プロキシ側: GET を `unstable_cache` 経由にし、配列以外は例外→502でキャッシュしない(2026-11-07)。
- 対象: `gas/コード.js` の `getExpensesWithCache` / `getFixedCostsWithCache` の `cache.put`。
- 症状: 行数がおよそ 700〜900 を超えると毎回の一覧取得がエラーになる。`{error}` 応答は Next.js 側で1時間キャッシュされ得る。
- 方針: `cache.put` を try/catch、またはチャンク分割(`putAll`)。プロキシは配列以外をキャッシュしない。
- GASデプロイ: **必要**。

#### 4-3. 削除したカード明細がメール取込で復活する ✅ 対応済み (2026-12-09)
- 対応 (2026-12-09): 明細にしたメールIDを `Import_Log`(source, id, processedAt。初回に自動作成)へ記録し、取込は列Eと同じ source の記録の両方で重複判定。導入前の行は次回の取込でIDだけ記録。`ingestEmail` は従来どおり `Ingest_Log`。
- 対象: `extract*Emails`(`newer_than:5d` + Data シートの MessageId 有無で重複判定)。
- 方針: 処理済み MessageId を明細とは別に記録(Gmail ラベル or Processed シート)。
- GASデプロイ: **必要**。

#### 4-4. `deleteFixedCost` が行番号指定 ✅ 対応済み (2026-11-07)
- 対応 (2026-11-07, GAS側): type/name/amount/day(+任意 category)で照合削除(id の行が一致しなければ全行検索、なければ `Fixed cost not found`)。照合フィールドが無い旧呼び出しは id を検証(0以上の整数・範囲内)して従来どおり行番号削除、ヘッダ行は削除不可。UI(`ManageView` の `handleDelete`)も id と type/name/amount/day/category を送るよう対応済み(2026-11-07)。
- 症状: 連続削除や手編集後の古い一覧から削除すると別の固定費を消す。id=-1 でヘッダ行削除。UI は失敗でも成功トースト。
- 方針: 名前・金額・日・種別で照合して削除、id 検証、UI で `data.success` 判定。
- GASデプロイ: **必要**。

#### 4-5. 書き込みに LockService がない ✅ 対応済み (2026-11-07)
- 対応 (2026-11-07): doPost の全書き込み action、`processFixedCostsForSource`、メール取込の重複判定+追加を `runWithScriptLock`(`tryLock(20000)`、try/finally で flush → release)で囲む。取得できなければ doPost は `{error:'Busy'}`、メール取込はログを残してスキップ(次回トリガーが `newer_than:5d` で再取込)。固定費トリガーは `tryLock(120000)` で長めに待ち、取れなければ警告ログを出す(2026-12-09 の 6-1 対応で同月の次回実行が補完)。
- 症状: 「全件読む → i+1 行目に書く」の間に別の削除が入ると隣の行を書き換える。取込の多重実行で二重登録。
- 方針: 書き込み処理全体を `LockService.getScriptLock()` で囲み、ロック内で再読込・照合。
- GASデプロイ: **必要**。

#### 4-6. source を検証していない ✅ 対応済み (2026-11-07)
- 対応 (2026-11-07, GAS側): `normalizeSource` で省略/空文字/`main`/`yahoo` のみ受理し、他は `{error:'Invalid source'}`(doGet/doPost 共通、LINE webhook 判定はその前)。キャッシュキーも正規化。プロキシ側も GET/POST で省略/`main`/`yahoo` 以外を GAS を呼ばず 400 で拒否(2026-11-07)。
- 症状: `'yahoo'` 以外は全て main 扱い。`'Yahoo'` 等のバグで個人用明細が家庭用シートへ混入し得る。未知 source のキャッシュキーは clearCache されない。
- 方針: プロキシと GAS で `main` / `yahoo` 以外を 400 で拒否、キャッシュキー正規化。
- GASデプロイ: GAS 側は必要(プロキシ側のみなら不要)。

### P1 — 体感速度(最優先)

#### 5-1. 書き込み後の `revalidateTag(tag, 'max')` で直後の再取得が古いデータを返す ✅ 対応済み (2026-11-07)
- 対象: `app/api/expenses/route.ts`。Next 16 の `'max'` は stale-while-revalidate。
- 症状: 保存直後の再取得で編集前の値が返り、楽観的更新が巻き戻る/削除した明細が復活する。
- 方針: `revalidateTag(tag, { expire: 0 })` で即時失効。
- GASデプロイ: 不要。

#### 5-2. 日付・金額の変更が GAS の応答待ち ✅ 対応済み (2026-11-07)
- 対象: `components/ExpenseDetailModal.tsx` の `handleUpdateDate` / `handleUpdateAmount`。
- 症状: カテゴリ変更・削除は即時反映なのに、日付・金額は GAS 往復(数秒)まで閉じない。
- 方針: 他操作と同じ楽観的更新(即反映して閉じる → 裏で送信、失敗時はトースト + 再取得で復元)。
- GASデプロイ: 不要。

#### 5-3. 裏の取得結果が後から行った編集を上書きする ✅ 対応済み (2026-11-07)
- 対象: `hooks/useExpenses.ts`。
- 症状: 起動直後の裏取得が終わる前に編集すると、届いた古い結果で巻き戻る。削除成功時は再取得しないため復活したまま残る。
- 方針: ローカル変更の世代カウンタを持ち、変更より前に始まった取得結果は破棄する。
- GASデプロイ: 不要。

#### 5-4. 手動入力・固定費操作が GAS の応答待ち ✅ 対応済み (2026-11-07)
- 対象: `components/ManageView.tsx`。
- 方針: 送信直後に入力欄をクリアして成功扱いにし、失敗時のみエラートースト(入力内容を復元)。
- GASデプロイ: 不要。

#### 5-6. 楽観的更新の書き込みが並行送信され、連続編集が照合に失敗する ✅ 対応済み (2026-11-07)
- 対象: `lib/write-queue.ts`(新規)、`components/ExpenseDetailModal.tsx`、`components/ManageView.tsx`、`hooks/useExpenses.ts`。
- 症状: 同じ明細を「金額変更→すぐ日付変更/削除」すると、2回目の厳密照合(変更後の値)が
  サーバー未反映のため `Transaction not found`。書き込みAの再取得がBの完了前に返るとBが一時的に巻き戻る。
  手入力の失敗時復元が、その後に入力中だった別内容を上書きする。
- 方針: 全 POST を1本の Promise チェーン(`postWrite`、`keepalive: true`)で順番に送る(前の成否に関わらず次を送る)。
  `useExpenses` は未完了の書き込みがある間、または取得開始後にローカル変更があった取得結果を適用せず
  (`shouldApplyFetch`)、キューが空になった時点で再取得して収束させる。
  手入力の失敗時は入力欄(店名・金額)が空でマウント中のときだけ復元し、それ以外は失敗内容をトースト表示。
- 追補 (2026-11-07): 書き込み中に始まった取得Yが、完了後に始まった取得Zより後に返ると古い値で上書きする問題に対し、
  キューの完了数(`settled`)を取得の前後で比較し、取得開始時に未完了の書き込みがあった/取得中に完了した結果も破棄
  (`fetchDiscardAction` で、より新しい取得が無ければ取り直す)。`postWrite` に `AbortSignal.timeout(45秒)` を付け、
  時間切れは失敗として次の書き込みへ進む(`keepalive` と併用可)。
- 追補2 (2026-11-07): タイムアウトは `WriteTimeoutError`(`isWriteTimeout`)として通常の失敗と区別し、手入力では入力欄を
  復元せず、モーダル・固定費でも「反映されている可能性があります。一覧で確認してください」と表示する(再送による二重登録防止)。
  書き込み前に読み始めた GET が `revalidateTag` 後に `unstable_cache` へ古い一覧を保存するレースに対し、書き込み後・破棄後・
  手動の再取得は `fresh=1` で Next.js キャッシュを迂回し、キャッシュは5分に短縮。API ルートに `maxDuration = 60`。
- GASデプロイ: 不要。

#### 5-5. メール取込・固定費トリガーの追加分が最大1時間画面に出ない ⏸️ 部分対応のまま見送り (2026-12-09)
- 症状: トリガーは GAS キャッシュのみ消し、Next.js の `expenses` タグ(1h)は残る。
- 方針: Next.js 側の revalidate を短縮(例: 5分)、またはシークレット付き再検証エンドポイントをトリガーから呼ぶ。
- 部分対応 (2026-11-07): Next.js の一覧キャッシュ(`unstable_cache`)を 5分に短縮し、手動の再取得は `fresh=1` で
  キャッシュを迂回して GAS を直接読むようにした(遅延は最大5分、再取得ボタンで即反映)。再検証エンドポイント案は未対応。
- ⏸️ 見送り (2026-12-09): 残りの再検証エンドポイント案は、新しい公開 API・秘密値(Vercel と GAS の両方)・トリガーからの UrlFetch が要り、
  簡単ではない。遅延は最大5分で、再取得ボタンで即反映できるため現状維持。
- GASデプロイ: 再検証エンドポイント案なら必要。

### P2 — 正確さ・UX

- 6-1. 固定費が 29〜31 日指定だとその日がない月に登録されない。トリガー失敗日も取りこぼす
  (`min(day, 月末) <= today` + 既存 uniqueId で重複防止)。GASデプロイ必要。
  ✅ 対応済み (2026-12-09): 登録日は `min(day, 月末)`。Script Property `FIXED_COSTS_DONE_<SOURCE>`(処理済みの日)の翌日〜今日の未登録分を登録日付で追加(同月内の補完。後から追加・改名した固定費は過去日付にしない)、IDは `Import_Log` にも記録して削除行を再登録しない。初回は当日のみ。
- 6-2. 取得データを正規化していない。手編集の `"1,200"` や空日付で合計が文字列連結・`undefined月`・
  ExpenseSearch の TypeError で画面が落ちる(`fetchExpenses` で Number/String 化と不正行除外)。
  ✅ 対応済み (2026-12-09): `normalizeExpenses` で数値・文字列化と日付/金額が不正な行の除外(取得時と端末キャッシュ読込時)。
- 6-3. 詳細モーダルの配色が画面テーマではなく OS のダークモードに従う(`isDarkMode` を渡す)。
  ✅ 対応済み (2026-12-09): `isDarkMode` を渡し、`dark:` を `.dark` 子孫限定のカスタムバリアントに。
- 6-4. モーダルで1項目保存すると他項目の未保存変更が黙って消える(保存ボタン統合 or 警告)。
  ✅ 対応済み (2026-12-09): 他項目に未保存の変更があれば1回目は警告、2回目でその項目だけ保存(`lib/expense-edit.ts`)。
- 6-5. ダッシュボードのカテゴリ絞り込みに収入が混ざる(「その他」が両方に存在)。
  ✅ 対応済み (2026-12-09): `expensesInCategory` で支出のみ。
- 6-6. iPhone のセーフエリア: `viewportFit: 'cover'` なし、`safe-area-top` / `scrollbar-hide` が未定義、
  Dashboard/Manage の下余白不足で最終行や保存ボタンが下部ナビに隠れる。
  ✅ 対応済み (2026-12-09): `viewportFit: 'cover'`、globals.css に `safe-area-top` / `scrollbar-hide` を定義、Dashboard/Manage の下余白を `7rem + safe-area`。
- 6-7. 管理画面: 固定費追加・削除がサーバー失敗を判定しない、`alert()` が1か所残存、手動入力の金額未検証。 ✅ 対応済み (2026-11-07)(4-4 の GAS 側照合は未対応)
- 6-8. 店舗一括カテゴリ変更で画面上は1行しか変わらない。未変更でも保存できる。
  ✅ 対応済み (2026-12-09): `updateMerchantLocal`(`applyMerchantCategory`)で同じ店舗の全行を更新、未変更なら保存ボタン無効。
- 6-9. カレンダーで斜めの縦スクロールでも月が切り替わる(`|dx| > |dy|` 判定)。
  ✅ 対応済み (2026-12-09): `swipeMonthDelta`(横50px以上かつ |dx| > 1.5|dy|)。
- 6-10. カテゴリ学習が先勝ちの部分一致で、後から追加した具体的なルールが効かない(最長一致優先)。GASデプロイ必要。
  ✅ 対応済み (2026-12-09): `determineCategory` を最長一致(同じ長さは上の行)に変更。

### P3 — 品質・硬化

- 7-1. ログイン: 試行回数制限なし。(パスワードの定数時間比較と `returnTo` の検証は U2 で対応済み。パスワードログインはパスキー移行後に廃止予定)
  ⏸️ 見送り (2026-12-09): パスワードログインは U6 で廃止済み(`/api/auth/verify` は常に 404)。パスキーのログインは端末の秘密鍵による署名が必要で、
  総当たりで突破できない。`login/verify` は SESSION_SECRET 署名付きのチャレンジCookie(5分)が必要で、GAS がチャレンジを1回限りで消費する。
  残るのは大量要求による GAS 呼び出し(実行枠の消費)だけで、Vercel のサーバーレスではインスタンス間で共有できない
  メモリ上の制限は効きにくく、共有ストアの追加は手間に見合わない。必要になれば Vercel Firewall のレート制限ルール(`/api/auth/login/*`)で対応する。
- 7-2. Sheets への数式インジェクション(先頭 `= + - @`)、`addTransaction` の金額・日付未検証。GASデプロイ必要。
  ✅ 対応済み (2026-12-09): `= + - @` 始まりは `'` 付きで文字列として保存(全書き込み・取込・固定費)、`addTransaction` / `addFixedCost` / `updateTransaction` / `updateCategory` の入力検証(SPECIFICATION §4)。
- 7-3. 収入/支出判定が3か所に重複、月カード集計が未メモ化。`lib/expense-analysis` に集約。
  ✅ 対応済み (2026-12-09): `isIncome` / `summarizeIncomeExpense` / `groupByMonth` に集約し、ダッシュボードの月カード集計を `useMemo`(`monthlyTotals`)。
- 7-4. アクセシビリティ: `lang="en"`、拡大禁止、アイコンボタンの `aria-label`、クリック可能 `div`、label 未紐付け。
  ✅ 対応済み (2026-12-09): `lang="ja"`、拡大禁止を削除(`maximumScale`/`userScalable`)、アイコンボタンに `aria-label`、明細行・日付セルを `button` に、label を `htmlFor`/`aria-label` で紐付け、固定費追加の金額を画面でも検証(`test/accessibility.test.mjs`)。
  - 2026-12-19: 拡大禁止は本人の希望で戻した(操作中に意図せず拡大して操作しにくいため)。仕様は `docs/SPECIFICATION.md`、テストは `test/ui-polish.test.mjs` の "no zoom"。
- 7-5. テスト空白: deleteFixedCost、メール取込(パース・重複判定)、processFixedCosts、source 検証。
  ✅ 対応済み (2026-12-09): `test/gas-write-safety.test.mjs` に楽天・JCB のパース、複数明細メール、取込の重複判定と `Import_Log`、
  固定費(月末丸め・補完・削除行・source 分離・不正な日)、入力検証を追加。deleteFixedCost と source 検証は既存テスト(同ファイル)で網羅。

## 設計レビュー (2026-11-07)

### 現行設計の評価

| 観点 | 評価 | 根拠 |
| --- | --- | --- |
| 体感速度 | △ | 遅さの根本は GAS Web App(コールド1〜3秒)。UI の楽観的更新が一部操作にしか効いていない |
| データモデル | ○ (2026-11-07 対応) | ~~明細に安定した行IDがない~~ → H列`RowId`を追加(下記2)。以下は対応前の評価: MessageId は同一メールの複数明細で共有され、行番号は削除でずれる。厳密照合・行ずれ・二重削除・固定費誤削除はすべてここが根本原因 |
| 整合性 | △ | 3層キャッシュ(localStorage / Next.js / GAS)の無効化経路が複雑。排他制御なし |
| セキュリティ | △ | Web 側の認証は堅いが、GAS URL が無認証の裏口。Vercel URL は公開(パスワードのみが扉) |
| 運用 | ○ (2026-11-07 対応) | `deploy.yml` で test → GAS → 確認 → 承認 → Vercel を1本化(下記3)。対応前: GAS は push で自動、Vercel は手動 CLI で順序を人が守る必要があった |
| 拡張性 | △ | 全期間の全明細を毎回まるごと返す。行数増でキャッシュ上限・転送量が効いてくる |

### 推奨する方向性(段階的)

1. **UI を全操作「即時反映」に統一**(5-1〜5-4)。バックエンドがどれだけ遅くてもタップの体感はほぼゼロになる。最小コストで最大効果。
2. **明細に一意ID列を追加** ✅ 対応済み (2026-11-07): Data/Yahoo_Data の H 列 `RowId`(UUID)を全追加経路で採番、
   既存行は `backfillRowIds()` で採番。単一明細の更新・削除は `rowId` + 既存の照合値の両方一致で行い、
   `rowId` 無し・未採番行は従来の厳密照合にフォールバック。UI は `rowId` を同送し、`isSameExpense` も `rowId` 優先。
   MessageId 列は取込の重複判定のため残す(4-3 は別途)。
3. **デプロイを1本化** ✅ 対応済み (2026-11-07): `.github/workflows/deploy.yml` が test → GAS(稼働中ビルドとの `gas/` 差分時のみ、`?action=version` で新ビルドを確認)→ GitHub Environment `production` の承認 → Vercel(`vercel deploy --prebuilt --prod`)を順に実行。GitHub 側の Secrets・Environment・Vercel Git 連携無効の設定はユーザー作業(SPECIFICATION「デプロイ」)。
4. **ホスティングと認証**(下記の比較で選択)。

### ホスティング比較(公開URLの不安 vs 速度)

速度を決めているのは「どこでホストするか」より「データが GAS/Sheets にあること」。
Vercel から NAS へ移しても GAS を経由する限り体感はほぼ変わらない(関数が米国リージョンなら NAS の方がむしろ近い)。

| 案 | 公開範囲 | 速度 | 手間・リスク |
| --- | --- | --- | --- |
| A. Vercel のまま硬化 | URL は公開、パスワード + 試行制限 + GAS 認証 | 現状維持 | 小。4-1・7-1 を直せば実用上十分 |
| B. Vercel + Cloudflare Access 等の前段認証 | 許可したメールアドレスのみ | 現状維持 | 中。独自ドメインが必要 |
| C. NAS + Tailscale(Next.js を NAS で動かし GAS はそのまま) | tailnet 内の端末のみ(外から見えない) | ほぼ同等 | 中。家族の端末にも Tailscale が必要。NAS 停止時は使えない |
| D. NAS + Tailscale + データをローカル DB(SQLite)へ | 同上 | **最速**(数十ms)。GAS 待ちが消える | 大。GAS は Gmail 取込・LINE 通知の役だけ残し、NAS の API へ書き込む形に作り替え。Sheets は閲覧用エクスポート |

## 2026-11-08 Yuki 追加・パスキー移行の後続タスク

- 8-1. パスキー追加時の本人への LINE 通知(設計書 §3.9)。管理者による招待悪用の可視化(Yuki への緩和策)。GASデプロイ必要。
  - **ブランチ `feat/backlog-8-gas` で実装済み・未デプロイ(2026-12-24)**: 招待での登録と設定画面の追加の成功後、ロックを解放してから本人の連携済み LINE へ送る
    (`notifyPasskeyAdded`、SPECIFICATION §2「本人のパスキー一覧・失効・全端末ログアウト」)。未連携・管理者には送らない。失効の通知・再送は無い。
    デプロイするまでは Yuki への説明を「当面は通知なし」とする。
- 8-2. 全端末が新 UI に切り替わったら Script Property `AUTHZ_ENFORCE=1`。約2週間後に U6(パスワード・v1 互換の削除)/
  G5(`AUTHZ_ENFORCE` 未設定時の互換と `PROXY_SECRET` 未設定時の素通しの削除。IMPROVEMENTS 4-1 の完了)。
  - **U6 対応(コード、2026-11)**: パスワードログインをコードで無効化(Vercel の `APP_PASSWORD` は削除しない決定。参照コードなし・残っていても無効)。
    `/api/auth/verify` は常に 404、`amr=pwd` は常に無効、`/login` のパスワード欄と bootstrap を削除。復旧は GAS エディタの
    `createAdminRecoveryInvite()` / `createYukiRecoveryInvite()` のみ(SPECIFICATION §2「認証」)。同時に招待画面のアプリ内ブラウザ不具合の修正と、
    アイドル30分のアプリロック(設計書§3.12)を追加。✅ 2026-12-09 利用者の判断でアイドル時間を30日に変更(顔認証は月1回程度、仕組みは維持)。
  - ✅ **U6 残り(2026-12-24)**: E2E(`test/auth.browser.mjs`・`test/statistics-search.browser.mjs`)のログインをパスキーに置換
    (Node 側はソフトウェア認証器、ブラウザは CDP の仮想認証器。SPECIFICATION §8「必須検証」)。CI では実行しない。
  - **残り**: GAS の `authGetAdminUser` / bootstrap 分岐の削除は G5 で検討(Next.js からは呼ばない)。
- 8-3. 三井住友カード(Vpass)の通知メールが 2025-03 以降「ご利用日時：」形式に変わり、`parseOliveBody`(旧「◇利用日：」形式)が
  取り込めていない可能性。新形式パーサと過去分の再取込。
  - **対応(コード)**: 新形式の純粋関数パーサ `parseVpassBody` と新旧両対応の `parseVpassEmail`、事前確認 `previewVpassReimport` /
    `previewVpassReimport202503`(書き込みなし)、再取込 `reimportVpassSince` / `reimportVpassSince202503`(手入力行と日付・金額が一致する明細は
    1対1でスキップ、ページごとにロック内で追記、約4.5分で中断し再実行で続きから)、形式確認 `debugLatestVpassParse`(SPECIFICATION §5「三井住友カード」)。
  - **形の診断: ブランチ `feat/backlog-8-gas` で実装済み・未デプロイ(2026-12-24)**: 別の行を店名や金額として読んでも「すべて yes」になる穴をふさぐため、
    `debugLatestVpassParse` に読み取り位置の形と `CHECK` を追加、`debugRecentVpassParse()`(最新20スレッドの集計)を新設、読めなかった通数をトリガーの警告と
    preview / 再取込の件数に追加。パーサの出力は変えていない(実際の形をログで確かめてから直す)。
  - **残り(ユーザー作業、GAS デプロイ後)**: `getPlainBody()` の実際の改行位置は未確認のため、
    `debugRecentVpassParse()`(「nothing read」「to CHECK」が 0)→ `previewVpassReimport202503()`(取込件数と手入力一致のスキップ数を確認)→
    `reimportVpassSince202503()`(「NOT complete」なら再実行)→ 個人用の明細で数件を目視確認。
    取れない場合は実行ログ(値は出ない)を共有してもらい、パーサを調整する。利用区分が `（買物）` 等以外の表記なら `VPASS_USAGE_SUFFIXES` に追加。
  - 注意: 管理者以外の人のカード通知を管理者 Gmail へ転送すると管理者の家計簿に入るため転送しない(SPECIFICATION §5 の注意)。
- 8-4. フェーズ2: 利用者(yuki)のカード通知の自動取込(設計書 `docs/design/2026-11-yuki-phase2-card-import.md`)。
  - **対応(コード)**: 家計簿 GAS の `ingestEmail`(`INGEST_SECRET` のみで認証、yuki のみ、パーサは Script Property で選択、`Ingest_Log` で削除済みの明細を復活させない、
    レート制限・大きさの上限・dryRun)とエディタ関数 `setupIngestSheet`(SPECIFICATION §5「カード通知の受け付け」)。
    中継スクリプト `relay/`(利用者の Google アカウントで動く。`gmail.readonly`、設定フォーム)と手順書 `docs/guides/card-import-setup.md`(SPECIFICATION §5「中継スクリプト」)。
  - **残り(ユーザー作業)**: GAS の push(承認後)→ `setupIngestSheet()` → `INGEST_PARSER_YUKI`・`INGEST_SECRET` の設定 → 管理者のリハーサル(設計書 §8.3 の 2)→
    レビュー済みタグ(例 `relay-v1`)→ 利用者の導入(手順書)。初回設定時の要確認事項は設計書 §10.3。
  - **明細なし(`noItems`)の通知の再送: ブランチ `feat/backlog-8-gas` で実装済み・未デプロイ(2026-12-24)**: 家計簿 GAS は `noItems` の id だけ読み直し、
    明細があれば追加して `Ingest_Log` の行を `added` に書き換える(`added` の id は従来どおり重複)。
    中継スクリプト relay-v2 の設定フォームに「処理済みを消して再送」と「明細なし n 通」の表示を追加。反映は家計簿 GAS → 中継スクリプト(手順書 11 章「更新」、
    新しいタグ `relay-v2`)の順。
  - **yuki の手入力行との照合: ブランチ `feat/backlog-8-gas` で実装済み・未デプロイ・既定で無効(2026-12-24)**: Script Property
    `INGEST_MANUAL_MATCH_UNTIL_YUKI`(`YYYY/MM/DD`)を設定した間だけ、利用日がその日以前の明細を同じ日付・金額の手入力行と1対1で照合し、一致すれば追加しない。
    デプロイ後に `setupIngestSheet()` を1回実行(`Ingest_Log` の見出し `matchedRowIds` を足す)。使うかどうかと期間は本人が決める。
  - 後続課題: 取込直後の `expenses` タグ無効化(設計書 §10.4)。

## 対応済み(参考)

- ダッシュボード初期表示が当月にならない問題(e4d5917)
- 明細の日付編集(4ff187c)
- JCB 通知メールの取込(673aadd)
