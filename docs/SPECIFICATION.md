# Kakeibo 現行仕様書

この文書は、現在実装されているKakeiboアプリの仕様と設計の正本です。
将来案ではなく、コードと本番運用が満たすべき現行仕様を記録します。

## 1. システム概要

Kakeiboは、Next.js製Webアプリ、Google Apps Script（GAS）、Google Sheetsで構成される
個人用家計簿です。WebアプリはVercelへ、GASはApps Script Webアプリへ個別にデプロイします。

```text
Browser
  -> Next.js /api/expenses
    -> GAS Web App
      -> Google Sheets
      -> Gmail（カード通知の読取）
      -> LINE Messaging API（月次レポート送信）
```

### データソース

| source | 用途 | 画面ルート | シート | 月次レポート宛先 Property | Web App |
| --- | --- | --- | --- | --- | --- |
| `main`または未指定 | 家庭用 | `/`, `/statistics`, `/calendar`, `/manage` | `Data` / `Config` / `Fixed` | `LINE_DESTINATION_MAIN` | 利用可 |
| `yahoo` | 個人用 | `/yahoo`, `/yahoo/statistics`, `/yahoo/calendar`, `/yahoo/manage` | `Yahoo_Data` / `Yahoo_Config` / `Yahoo_Fixed` | `LINE_DESTINATION_YAHOO` | 利用可 |
| `yuki` | Yuki 用 | `/yuki`, `/yuki/statistics`, `/yuki/calendar`, `/yuki/manage` | `Yuki_Data` / `Yuki_Config` / `Yuki_Fixed` | `LINE_DESTINATION_YUKI` | actor 必須(actor 無しは`{ "error": "Forbidden" }`。§4「利用者の照合」) |

コンポーネント、API、GASの全レイヤーでsource分離を維持します。
GASはsourceレジストリ(`gas/コード.js`の`SOURCES`)を正本とし、シート名・キャッシュキー・LINE宛先・ラベルを
すべてレジストリから引きます。未知のsource(内部処理での省略を含む)は例外とし、`main`へは落ち込みません。
「未指定=main」はWeb App入力(`doGet`/`doPost`の`source`)の旧クライアント互換としてのみ残しています。
`yuki`のシートはGASエディタで`setupSourceSheets()`(または`setupSourceSheets('yuki')`)を実行して作成します(§3)。

UIのsourceレジストリは`lib/sources.ts`(id・ラベル・画面ルート・見出し・テーマ)で、id・順序・ラベルはGASの`SOURCES`と一致することを
テスト(`test/sources-theme.test.mjs`)で確認します。プロキシの`isAllowedSource`も同じidを受理します。

## 2. 画面仕様

下部タブは「レポート・統計・カレンダー・管理」の順で、遷移先でもsourceを維持します(パスの先頭`/yahoo`・`/yuki`でsourceを決め、
それ以外は`main`。`?source=`クエリでは切り替えません)。

全画面は同じコンポーネントに`source`を必ず渡します(`main`も明示し、未指定時に`main`とみなす既定値はありません)。
一覧取得(`/api/expenses?source=...`)・書き込みも常に`source`を送ります。

### アクセシビリティ(2026-12-09)

- `<html lang="ja">`。拡大・縮小を禁止します(2026-12-19 本人の希望。操作中に意図せず拡大して操作しにくいため): viewportに`maximumScale: 1`・`minimumScale: 1`・`userScalable: false`、`html`/`body`に`touch-action: manipulation`(ダブルタップの拡大を止める)、`components/ZoomGuard.tsx`がiOSのピンチ(`gesturestart`/`gesturechange`/`gestureend`と2本指の`touchmove`)を止める。1本指のスクロールとスワイプは止めない。`viewportFit: "cover"`で、上部はヘッダーの`safe-area-top`(ホーム・管理)、ヘッダーのないカレンダー・統計は`main`の`pt-[env(safe-area-inset-top)]`と、スクロールした中身が時計の裏を流れないよう安全領域の高さの固定の帯`components/SafeAreaTopBand.tsx`(ヘッダーと同じ色、`z-40`)、中央寄せの画面(ログイン・ロック画面、招待、パスキー・LINE設定)と読み込み中の表示は`safe-area-y`(上下とも`1rem + env(safe-area-inset-*)`)、明細の詳細モーダルは上下の余白と最大高さで、下部は各画面の下余白(`7rem + env(safe-area-inset-bottom)`)で下部ナビ・ホームインジケータを避けます。トースト(sonner)は`lib/toast-offset.ts`の`offset`/`mobileOffset`(600px以下)の上端に`env(safe-area-inset-top)`を足し、ステータスバーに重ねません(2026-12-30)。
- アイコンだけのボタンには`aria-label`を付け、押せる明細行・カレンダーの日付は`button`要素にします。入力欄は`label`の`htmlFor`か`aria-label`で名前を持ちます。

### テーマ

| source | 配色 | アクセント | 背景・ステータスバー | PWA |
| --- | --- | --- | --- | --- |
| `main` | ライト | indigo | 白(`#ffffff`) | `app/manifest.ts`(start_url `/`) |
| `yahoo` | ダーク | indigo | `#020617` | `public/yahoo-manifest.json`(start_url `/yahoo`) |
| `yuki` | ライト(淡いピンク) | pink | `#fdf2f8`(pink-50)。カードは白、境界線はpink-100 | `public/yuki-manifest.json`(start_url `/yuki`、scope `/`、アイコンは専用画像の用意まで`/image.png`を流用) |

- 各画面はsourceのテーマ(`lib/sources.ts`)からダーク配色の有無とアクセントを決め、アクセント色とライト時の背景・カードの
  クラスは`lib/theme.ts`の対応表から取ります。Tailwindが検出できるよう、対応表には完全なクラス名だけを書きます。
- indigoの対応表は従来main・yahooで使っていたクラスそのもので、main・yahooの見た目は変わりません(テストで固定)。
- 円グラフのカテゴリ色はテーマに関係なく共通です。
- `/yuki`配下は`yuki`を持つ利用者(Yuki)だけが開けます(下記「認証」「画面の振り分け」)。

### 家計簿の切替

- sourcesを2つ以上持つ利用者には、各画面(レポート・統計・カレンダー・管理)の上部に家計簿の切替を表示します
  (Yuki:「Yuki / 家庭用」、管理者:「家庭用 / 個人用」。順序はホームが先)。同じタブのまま対応するルートへ移動します
  (例:`/yuki/calendar` ⇄ `/calendar`)。
- 切替の表示は`GET /api/auth/session`(`{ sources, homeSource }`。userId・秘密値は返さない)から作り、表示のみに使います。
  権限はmiddleware・プロキシ・GASが判定します。
- 管理画面の下部に「ログアウト」があります(この端末のCookie削除と`kakeibo_`始まりのlocalStorageの消去)。

### 認証

設計書`docs/design/2026-11-yuki-and-passkeys.md` §3・§4。ログインはパスキー(WebAuthn、Face ID 等)だけで行います。
移行期間の共有パスワードでのログインは**コードで無効化済み**です(設計書§11 U6。Vercelの`APP_PASSWORD`は残っていても何も変わりません)。

- セッション(`kakeibo_session`、v2): `v2.<発行>.<期限>.<nonce>.<userId>.<epoch>.<sources>.<amr>.<署名>`をHMAC-SHA256(`SESSION_SECRET`)で署名し、
  30日間設定します。sourcesは`+`区切りでホームのsourceが先頭、amrは`pk`(パスキー)だけを発行します(`pwd`は移行期間の共有パスワード)。
  CookieはHttpOnly・SameSite=Strict・Path=/で、本番ではSecureです。トークンは512文字以下。
- `readSession`は署名・30日の期限・未来の発行時刻(60秒を超える時計差)・形式(userId・epoch・既知のsourceのみ、重複なし)を検証し、
  **`amr=pwd`のセッションは環境変数に関係なく常に無効**にします(移行期間のパスワードセッションは、次のアクセスで画面は`/login?reason=session`、APIは401)。
  v1(利用者情報の無い旧形式)は無効で、再ログインが必要です。
- パスワードログイン`POST /api/auth/verify`は廃止済みで、公開パスのまま**常に404 `{ error: 'Not Found' }`**を返します
  (要求を読まず、Cookieを発行せず、GASも呼びません。開いたままの古いログイン画面に「パスワードでのログインは終了しました」を出させるため残しています)。
  `APP_PASSWORD`を参照するコードはありません。GASの`authGetAdminUser`はNext.jsから呼ばれなくなりました(GAS側の削除はG5で検討)。
- **復旧手段**: パスキーを使えなくなった利用者は、GASエディタの`createAdminRecoveryInvite()`(管理者、10分)/`createYukiRecoveryInvite()`(Yuki、24時間)で
  発行した復旧用の招待リンクから登録し直すだけです(§4「認証の運用」)。パスワードの再設定は非常口にしません。
- `middleware.ts`は**公開パス以外をすべて保護**します(matcherはNextのビルド資産`_next/static`・`_next/image`以外の全パス)。
  公開パス(完全一致): `/login`、`/invite`、`/api/auth/verify`、`/api/line/webhook`、`/manifest.webmanifest`、`/yahoo-manifest.json`、
  `/yuki-manifest.json`、`/image.png`、`/psyduck.png`、`/icon.png`、`/apple-icon.png`、`/favicon.ico`。公開(配下): `/api/auth/register/`、`/api/auth/login/`、`/_next/`。
  `/loginX`のような類似パスは保護されます。判定は`lib/access.ts`の純粋関数(`decideAccess`)です。
- セッションが無効なとき: 画面は`/login?returnTo=<パス>&reason=session`へ307、APIは401。無効なCookieは削除します。
- セッションは有効でもアプリがロック中のとき(下記「アプリロック」): 画面は`/login?returnTo=<パス>&reason=locked`へ307、APIは401 `{ error: 'Locked' }`。
  セッションCookieは削除しません。
- 画面の振り分け: パスの先頭(`/yahoo`・`/yuki`、それ以外はmain)のsourceがセッションのsourcesに無ければ、利用者のホーム
  (管理者`/`、Yuki`/yuki`)へ307。APIのsourceはAPI自身が検査します(`/api/expenses`は403)。存在しないパスはログイン後にNextの404。
- ログイン後の遷移先: `returnTo`が同一オリジンの相対パス(`/`始まりで`//`・`\`・制御文字を含まない、`/login`・`/api`以外)かつ
  そのsourceをセッションが持つときだけ採用し、それ以外はホーム。サーバーが検証して`redirectTo`で返します。
- 失効: `epoch`の照合はGAS(§4「利用者の照合」)。プロキシはGASの`SessionRevoked`を401にしてCookieを削除します。
  全セッションの失効は`SESSION_SECRET`のローテーション。`POST /api/auth/logout`はこの端末のCookieを削除します。
- 端末内のキャッシュ: localStorageのキーはすべて`kakeibo_`で始まります。次のとき`kakeibo_`始まりをすべて消去します。
  - `/api/expenses`の取得(`lib/api.ts`)・書き込み(`lib/write-queue.ts`)が401を受けたとき(消去して`/login?reason=session`へ)
  - `/login?reason=session`を開いたとき
  - ログイン成功時に利用者が変わったとき(`kakeibo_user`の記録が別のuserId、または記録が無い。消去してから記録)
  - ログアウト時
  - パスキーでのログイン成功時・招待での登録完了時も、上と同じく`kakeibo_user`で利用者の変更を判定します。
  - アプリロック(401 `Locked`、`/login?reason=locked`)では**消去しません**(同じ利用者・同じセッションのため、解除後に再取得しない)。
    ロック画面で別の利用者がログインした場合は、上のログイン成功時の規則で消去されます。

#### アプリロック(アイドル30日で顔認証を再要求)

設計書§3.12。最後の利用から**30日**(`lib/app-lock.ts`の`APP_LOCK_IDLE_MS`。唯一の定義)を超えて開いた・戻ってきたら、セッションは残したまま顔認証を求めます。
2026-12-09 に利用者の判断で30分から30日へ変更(顔認証は月に1回程度でよい)。ロックの30日はセッションの有効期間(ログインから30日)と同じため、実際にはほぼセッション切れのときに顔認証が求められます(ロックの仕組みは、セッションより先に端末を長く放置した場合のために残しています)。

- サーバー: 署名付きCookie`kakeibo_active`(`a1.<期限>.<userId>.<epoch>.<署名>`)。署名鍵は`HMAC-SHA256(SESSION_SECRET, "kakeibo/app-lock-active/v1")`で
  導出した用途専用の鍵(セッション・チャレンジとは相互に受理されない)。セッションのuserId・epochと一致するときだけ有効(全端末ログアウトのepoch+1でも無効)。
  HttpOnly・SameSite=Strict・Path=/・本番Secure・有効30日+1分(30日+ping間隔1分のスライド)。
  - 発行: パスキーログイン(`login/verify`)と招待登録(`register/verify`)の成功時。
  - 更新: middlewareが、ロックを通過した保護パス(画面・API)への要求ごとに30日+1分先へ更新(Next.jsのリンクprefetchは除く)。
  - ロック: 有効なセッションで`kakeibo_active`が無い・期限切れ・別のuserId/epoch・改ざんなら、画面は`/login?returnTo=<パス>&reason=locked`、
    APIは401 `Locked`。source の振り分けより先に判定します(ロック中は何も見せない)。
  - 対象外: 公開パス(`/login`、`/invite`、`/api/auth/login/*`・`register/*`、`/api/auth/verify`、webhook、manifest・アイコン)と`/api/auth/logout`(ロック中でもこの端末のログアウトは可能)。
    `/settings/*`(パスキー一覧等)は対象です。
  - `/login`を開くと`kakeibo_active`を削除します(ロック画面から戻る操作で顔認証を迂回させない)。ログアウトも削除します。
- クライアント(`components/AppLockGuard.tsx`、ルートlayoutに配置、公開パスでは何もしない):
  - 操作(pointerdown・keydown・click)の時刻をlocalStorage`kakeibo_last_active`に記録し、1分に1回だけ`GET /api/auth/session`でサーバーのCookieを更新します。
  - 最後の操作から30日を超えていたら、画面が可視になったとき(iOSのホーム画面アプリはメモリから復帰しても要求を出さないため`visibilitychange`で判定)、
    bfcacheからの復帰、最初のタップ(そのタップは捕捉段階で止めて編集を始めさせない)、表示中の30秒ごとの確認のいずれかで
    `/login?returnTo=<今の画面>&reason=locked`へ移ります。ロック画面は自動で顔認証を始め、成功後はサーバーが検証した`returnTo`(元の画面)へ戻ります。
  - 書き込みキュー(`lib/write-queue.ts`)に未完了の書き込みがあれば、空になってから移ります。サーバーの窓(30日+1分)はクライアントの判定(30日)より
    ping間隔ぶん長いため、クライアントが「利用中」とみなしている間に送った書き込みがロックで拒否されることはありません。
  - API(`/api/expenses`の取得・書き込み、`/settings/*`の各API、ping)が401 `Locked`を返したら、localStorageを消さずにロック画面へ移ります。
  - ログイン成功・招待登録の完了で`kakeibo_last_active`を現在時刻にします(戻った画面がすぐ再ロックされないため)。
- ストレージが使えない端末ではクライアントの判定が働かず、サーバーの30日+1分でロックします。リリース直後は既存の全端末が一度ロックされます(`kakeibo_active`が無いため)。

#### パスキー(WebAuthn)

設計書§3.1〜3.6・§3.10。サーバーは`@simplewebauthn/server` 14.0.3、ブラウザーは`@simplewebauthn/browser` 14.0.0(どちらも完全固定)。
検証はNode.jsのRoute Handler(`/api/auth/*`)だけで行い、middleware(Edge)では行いません。GASは署名を検証せず、検証済みの結果を保存・照合します(§4「認証API」)。

- RP ID・origin: Vercel環境変数`WEBAUTHN_RP_ID`(ホスト名)と`WEBAUTHN_ORIGIN`(`https://<ホスト>`。パスなし、末尾`/`なし。
  httpは`localhost`のみ)だけから決め、`Host`ヘッダ等リクエストからは導出しません。originのホストはRP IDかそのサブドメインであること。
  未設定・不正のときはパスキーの全API(下表)が503で、GASを呼ばずCookieも出しません(プレビュー環境は認証無効)。
- 方式: discoverable credential(`residentKey: required`)、`userVerification: required`、`attestation: none`、ES256(-7)/RS256(-257)、
  タイムアウト120秒。WebAuthnの`user.id`(userHandle)は userId のUTF-8バイト列。
- チャレンジCookie`kakeibo_webauthn`: `wa1.<purpose>.<発行>.<期限>.<challenge>.<binding>.<署名>`。challengeは32バイト乱数(base64url)。
  署名鍵は`HMAC-SHA256(SESSION_SECRET, "kakeibo/webauthn-challenge/v1")`で導出した用途専用の鍵(セッションとは鍵も書式も別で、相互に受理されない)。
  HttpOnly・SameSite=Strict・Path=`/api/auth`・本番Secure・有効5分。目的(purpose)と対象(binding)を固定し、verify系は成功・失敗に関わらず削除します。

  | purpose | 発行 | binding | 受理 |
  | --- | --- | --- | --- |
  | `register` | `register/options` | 招待トークンのSHA-256 | `register/verify`(同じトークン) |
  | `login` | `login/options` | `-` | `login/verify` |
  | `reauth` | `passkeys/add/options` | セッションのuserId | `passkeys/add/reauth` |
  | `add` | `passkeys/add/reauth`(再認証成功後の新しいチャレンジ) | セッションのuserId | `passkeys/add/verify` |

  移行期間の`bootstrap`(パスワード再入力)は廃止し、発行も受理もしません(旧Cookieは`ChallengeInvalid`)。

- 1回限り: チャレンジのSHA-256(`challengeHash`、UTF-8のbase64url文字列のSHA-256・小文字16進)をGASが5分記録し、
  2回目は`ChallengeReused`(→ 400 `ChallengeInvalid`)。ログイン・再認証では公開鍵の取得(`authGetCredential`)と同じ往復で記録します
  (署名検証の前に記録するので、検証に失敗したチャレンジも使用済みになります。画面は失敗のたびにチャレンジを取り直します)。
- API(すべてPOST、応答は`Cache-Control: no-store`。エラーは固定の語のみで、GAS・ライブラリの詳細、チャレンジ、トークンを含めません):

  | API | 公開 | 処理 | 成功時 |
  | --- | --- | --- | --- |
  | `/api/auth/register/options` `{ token }` | 公開 | 招待トークンのSHA-256だけをGAS`authPeekInvite`へ(トークン自体は送らない)。`excludeCredentials`=その利用者の既存パスキー | `{ options, displayName }` + register Cookie |
  | `/api/auth/register/verify` `{ token, response }` | 公開 | Cookie(同じ招待)→ 登録検証(challenge・origin・rpID・UV)→ `authConsumeInviteAndAddCredential`(招待消費+追加を原子的に) | `{ success, userId, redirectTo: ホーム }` + `amr=pk`のセッション + `kakeibo_active` |
  | `/api/auth/login/options` | 公開 | GAS往復なし。`allowCredentials`なし。応答後(`after()`)にGASの起動待ちを先に済ませるため`?action=version`を1回送る(インスタンスごとに60秒に1回まで。失敗は無視) | `{ options }` + login Cookie |
  | `/api/auth/login/verify` `{ response, returnTo? }` | 公開 | Cookie → userHandle必須 → `authGetCredential`(`challengeHash`付き。チャレンジの1回性をここで確認)→ userHandle・パスキーの所有者・GASの利用者が一致 → 署名・UV・カウンタ検証 → 応答後(`after()`)に`authRecordCredentialUse`(challengeHashなし。`challengeBusy`なら応答後にchallengeHash付き。どちらの印も無い旧GASのときだけ、従来どおり応答前にchallengeHash付きで呼ぶ) | `{ success, userId, redirectTo }`(returnToは`postLoginPath`で検証)+ `amr=pk`のセッション + `kakeibo_active`(アプリロックの解除) |
  | `/api/auth/passkeys/add/options` | 要セッション | `authListCredentials`(actor)。1件以上: 本人のパスキーだけを`allowCredentials`にした再認証 | `{ mode: 'reauth', options }` + reauth Cookie。0件: 403 `NotAllowed`(復旧招待で登録し直す) |
  | `/api/auth/passkeys/add/reauth` `{ response }` | 要セッション | reauth Cookie → login/verifyと同じ検証(userHandleとパスキーの所有者がセッションの利用者)→ epochがセッションと一致 → `authListCredentials`(excludeCredentials) | 登録用の**新しい**`{ options }` + add Cookie |
  | `/api/auth/passkeys/add/verify` `{ response }` | 要セッション | add Cookie(セッションのuserId)→ 登録検証 → `authAddCredential`(actor。`bootstrap`は送らない。GASがepoch・既存パスキーを確認) | `{ success, credentialCount }` + セッションを`amr=pk`で発行し直す |

  `/api/auth/passkeys/add/bootstrap`(パスワード再入力)はルートごと削除しました。

- エラー: 400 `Invalid request` / `ChallengeInvalid`(Cookieなし・期限切れ・目的違い・別の対象・再利用)/ `VerificationFailed`(登録検証の失敗)、
  401 `VerificationFailed`(認証検証の失敗・userHandle不一致・カウンタ後退・失効済みや存在しないパスキー)、401 `Unauthorized`(セッション無効、GAS`SessionRevoked`。セッションCookieを削除)、
  401 `Locked`(セッションは有効でアプリロック中。middleware が返す。Cookieは削除しない)、
  403 `NotAllowed`(パスキー0件での追加、GASの`NoExistingCredential`・`BootstrapNotAllowed`)、409 `CredentialExists`、410 `InviteInvalid`、
  503 `Service Unavailable`(設定不備・GASの失敗)。`authGetCredential`の`ChallengeReused`は400 `ChallengeInvalid`。
  応答前に呼ぶ`authRecordCredentialUse`の失敗は`ChallengeReused`・`CredentialNotFound`だけがログイン失敗で、
  それ以外(`Busy`等)はログのみでログインを続けます。応答後に呼ぶものの失敗はログのみです。
  このため、ログインの最中に失効されたパスキーでもそのログインは通りますが、失効でepochが上がるので、そのセッションは最初のGAS呼び出しで無効になります。
  `challengeHash`付きの`authGetCredential`は署名検証の前にロックを取るため、有効なcredentialIdを知る者が偽の署名を繰り返すとロックが短時間ふさがります(待ちは5秒まで)。
- カウンタ: 保存値・応答値のどちらかが0より大きく、応答値が保存値以下なら拒否(複製された認証器の検出)。iCloudキーチェーン等の同期パスキーは常に0で、0同士は許可。
  GASはカウンタが増えたときだけ更新します。
- 招待画面`/invite#<token>`: トークンはURLフラグメントから読みます。通常のブラウザーでは直ちにアドレスバー・履歴から消します(`history.replaceState`)。
  - **LINE等のアプリ内ブラウザー(`isInAppBrowser`)では消しません**。メニューの「Safariで開く」は今のURLをSafariへ渡すため、消すとトークンの無いURLが渡り
    「招待リンクが正しくありません」になっていました(本番で発生)。登録が完了した時点で、どのブラウザーでも消します。
  - アプリ内ブラウザーでは「Safariで開く」案内に加え、トークンが無いときのエラー文にも「うまくいかない場合は、届いたリンクを長押しでコピーし、
    Safari のアドレス欄に貼り付けて開いてください(iMessage で送ってもらうと確実です)」の案内を表示します。
  - 判断: アプリ内ブラウザーの履歴にトークン付きURLが残りますが、招待は1回限り・24時間(管理者の復旧招待は10分)で、登録に使うと消費されるため許容します。
  - 登録完了後はホーム画面追加とPWA(Safariとログイン状態が別)の案内を表示します。
- `/login`: 画面表示時にチャレンジを先に取得し(4分を過ぎたら取り直す。iOSはタップ直後のWebAuthn呼び出しを求めるため)、
  取得できた直後に**1回だけ自動で**パスキー認証(Face ID)を始めます。
  - 自動で始めない条件: ログアウト直後(`logout()`の遷移先`/login?loggedOut=1`。`reason=session`の期限切れ・失効では自動で始める)、
    WebAuthn非対応のブラウザー、アプリ内ブラウザー(LINE等)。アプリロックのロック画面(`reason=locked`)では自動で始め、
    「しばらく操作がなかったため、ロックしました」を表示します。
  - 自動の試行が拒否された(iOSでタップなしの呼び出しが`NotAllowedError`になる等)・キャンセルされた場合は、エラー文を出さずに
    「顔認証でログイン」ボタンに戻ります(小さく「ボタンを押すと顔認証が始まります」)。自動の試行は1ページで1回だけで、失敗後に繰り返しません。
    ボタンからの再試行はチャレンジを取り直して行い、失敗理由を表示します。認証後のサーバー検証の失敗(401等)は自動でも表示します。
  - 成功時はボタンと同じ処理(`kakeibo_user`による消去・記録、`kakeibo_last_active`の更新、サーバーが検証した`redirectTo`へ全画面遷移)。
  - Conditional UI(`mediation: 'conditional'`、入力欄の自動入力候補にパスキーを出す方式)は使いません。ユーザー名入力欄もパスワード欄も
    無いため候補を出す場所が無く、iOSでの挙動差もあるためです。
  パスワード欄はありません(U6で削除)。画面下部に「パスキーを使えなくなったときは、管理者に復旧用の招待リンクを依頼してください」を表示します。
- `/settings/passkeys`(管理画面下部の「パスキー」から)の「パスキーを追加」: 既存パスキーで本人確認 → 新しいパスキーを登録、の2タップ。
  パスキーが無い利用者は追加できません(403。復旧招待で登録し直す)。追加後に1件だけなら2つ目の登録を勧めます。
  `/settings/*`は利用者の画面で、sourcesに関係なくログイン中なら開けます(未ログインは`/login`)。

#### 本人のパスキー一覧・失効・全端末ログアウト

設計書§3.8・§3.9(U4)。`/settings/passkeys`(管理画面下部の「パスキー」)に、追加と同じ画面でまとめています。すべて要セッション・POST・`no-store`で、
actorは常にセッションから付け、ブラウザーが送った`actorUserId`等は使いません。

| API | GAS | 成功時 | 主なエラー |
| --- | --- | --- | --- |
| `/api/auth/passkeys/list` | `authListCredentials` | `{ credentials: [{ credentialId, label, synced, createdAt, lastUsedAt }] }`(公開鍵なし。`synced`はdeviceType=multiDeviceまたはbackedUp) | 401(Cookie削除)、503 |
| `/api/auth/passkeys/revoke` `{ credentialId }` | `authRevokeCredential`(本人のものだけ。epoch+1) | `{ success, loggedOut: true }` + **この端末のセッションCookieも削除** | 400(形式)、404 `CredentialNotFound`(他人のもの・失効済みを含む)、401、503 |
| `/api/auth/logout/all` | `authBumpEpoch`(epoch+1) | `{ success, loggedOut: true }` + この端末のセッションCookieを削除 | 401、503 |

- 失効・全端末ログアウトはepochを上げるため、この端末を含む本人の全セッションが無効になります(GASの`SessionRevoked`)。
  画面は`kakeibo_`のlocalStorageを消去して`/login?loggedOut=1`へ移ります(`logout()`。顔認証は自動で始めない)。操作は2回タップで確定し、最後の1つの失効は招待が必要になる旨を表示します。
- 一覧の読み取りはNext.jsキャッシュの5分間、旧Cookieでも返り得ます(§4、設計書§5.7で許容。書き込みは即時に拒否)。
- パスキーが1つだけのときは2つ目の登録を勧めます。
- パスキー追加時の本人のLINEへの通知(設計書§3.9、IMPROVEMENTS 8-1): パスキーが追加されたとき(招待リンクでの登録 `authConsumeInviteAndAddCredential`、
  設定画面の追加 `authAddCredential`)、GASはScript Lockを解放した後に、本人の連携済みの宛先(本人のsourceのうち`lineOptional`のもの。現状`LINE_DESTINATION_YUKI`)へ
  日時・端末名・方法(初回登録/復旧用の招待/設定画面)・登録済みの数を送ります。招待の悪用に本人が気づけるようにするためです。
  - 未連携の利用者と、`lineOptional`のsourceを持たない管理者には送りません。宛先がLINE userIdの形でなければ送りません。失効は通知しません。
  - 送信の失敗は登録の結果にも応答にも影響しません(再送なし。ログは固定文言と件数だけ)。通知が来ないことは「追加が無かった」ことの保証にはなりません。

#### LINE連携の画面とwebhook

設計書§5.4(U5)。GAS側の契約は§4「LINE連携(宛先の設定)」。

- 画面`/settings/line`: レジストリで`lineOptional`のsource(現状`yuki`)を持つ利用者だけが使えます(管理画面のリンクは`lineOptional`の家計簿でだけ表示)。
  「連携コードを発行」→ コード(10文字)を表示 → LINE公式アカウントへ送る → 画面が5秒ごとに状態を確認(最大11分)→ 候補のLINE表示名を表示 →
  「はい」で確定/「いいえ」で取り消し。発行済みのコードは再表示できません(再発行)。
- API(要セッション・POST・`no-store`。`lineOptional`のsourceが無い利用者は403でGASを呼ばない。actor・宛先sourceはサーバー/GASが決める):

  | API | GAS | 成功時 |
  | --- | --- | --- |
  | `/api/auth/line-link/code` | `authCreateLineLinkCode` | `{ code, expiresAt }`(コードはこの応答だけ。ログに出さない) |
  | `/api/auth/line-link/status` | `authGetLineLinkCandidate` | `{ status: 'none' }` / `{ status: 'pending', expiresAt }` / `{ status: 'candidate', displayName, expiresAt }`(LINE userIdは返さない) |
  | `/api/auth/line-link/confirm` `{ decision: 'confirm' \| 'cancel' }` | `authConfirmLineLink` | `{ success, decision }` |

  エラー: 401(Cookie削除)、403 `NotAllowed`(GASの`Forbidden`を含む)、409 `NoCandidate`、503 `ProfileUnavailable`/`Service Unavailable`。
- webhook`POST /api/line/webhook`(公開。署名が認証):
  1. `LINE_CHANNEL_SECRET`未設定は503。
  2. `request.text()`の生本文(256KB以下)に対し、`X-Line-Signature`をHMAC-SHA256(`LINE_CHANNEL_SECRET`)のBase64と定数時間比較。
     欠落・不一致・本文の改変(JSONとして等価な空白違いを含む)は401で、本文を解析もログ出力もしません。
  3. 署名が正しければ常に200を即座に返し、その後(`after()`)、1対1トークのテキストメッセージで全体が連携コードの書式
     (前後の空白を除き大文字化して`[2-9A-HJ-NP-Z]{10}`)のものだけを、1回の配信につき最大5件、GAS`authLinkLine { code, lineUserId }`へ`key`+`authKey`付きで送ります。
     再送(`deliveryContext.isRedelivery`)・standby・グループ・その他のイベントは無視します。レート制限・失敗回数はGAS側です。
  4. 照合に成功し、かつVercelに`LINE_CHANNEL_ACCESS_TOKEN`が設定されているときだけ、LINEのreply APIで「アプリで確定してください」と返信します
     (設計書§5.4の「成功時のみ返信」。未設定なら返信しない)。
  - ログにはGASのエラーコードと固定文言だけを出し、コード・LINE userId・本文・署名・トークンを出しません。
  - 運用: LINE Developersでwebhook URLを`https://<本番ドメイン>/api/line/webhook`に変更する(移行前はGASがwebhookを無視するだけ)。

### レポート

- 当月を初期表示し、月カードの横スワイプで表示月を切り替えます。
- 月ごとの収入、支出、収支、カテゴリ別円グラフ、明細履歴を表示します。
- `Type === "Income"`のみ収入、それ以外は支出です。
- カテゴリ(円グラフの凡例)を選ぶと、その月の**支出だけ**を絞り込みます(同名の収入カテゴリ「その他」等は含めない。2026-12-09)。
- 履歴の明細を選ぶと詳細モーダルを表示します。

### 明細詳細

レポート、カレンダー、支出検索結果の明細から同じ詳細モーダルを開きます。

- モーダルはPortalでbody直下に配置し、下部タブより前面に表示します。
- 動的ビューポート高と上下のセーフエリアに合わせて高さを制限し、削除ボタンまで内部スクロールできます。
- 表示中は背景スクロールを止め、閉じると元の位置・スタイル・フォーカスへ戻します。
- ダイアログ内でTab移動し、Escapeまたは閉じるボタンで閉じられます。
- 配色は開いた画面の家計簿のテーマ(`isDarkMode`)に従い、端末のダークモード設定には従いません
  (`dark:`はTailwindのカスタムバリアントで`.dark`の子孫だけに効く。2026-12-09)。
- 日付・金額・カテゴリは項目ごとに保存し、保存するとモーダルを閉じます。他の項目に未保存の変更があるときは、
  1回目のタップで「〜の変更がまだ保存されていません」と警告し、2回目のタップでその項目だけを保存します(入力を変えると警告は解除。2026-12-09)。

- 選択した明細1件の日付を変更できます(`YYYY/MM/DD`のみ、時刻は扱いません)。
- 選択した明細1件の金額を変更できます(正の数のみ)。
- カテゴリ変更は範囲を選択できます。候補は明細の種別で切り替わります
  (`lib/categories.ts`、両source共通)。
  - 支出: 未分類・食費・カフェ・交通費・音ゲー・ダーツ・日用品・交際費・医療費・
    住居費・インフラ・旅行・その他・固定費・身だしなみ
  - 収入: 給料・臨時収入・賞与・立て替え・その他
  - 「この店舗すべて」: 同じ店舗名の既存明細を両source(家庭用・個人用)で更新し、
    Configにも今後の自動分類ルールとして保存します(2タップ確認)。画面上も同じ店舗名の明細をすべて即時に変更します。
    GAS側の対象範囲は利用者の権限で絞られます(§4「POST actions」の`updateCategory`)。
  - 「この明細のみ」: 選択した1件だけを変更し、自動分類ルールは変更しません。
  - 選択中のカテゴリが現在と同じ間は保存できません(ボタン無効)。
- 明細1件を削除できます(2タップ確認)。
- 破壊的でない書き込みは楽観的更新で即時反映し、結果はトーストで通知します。
  書き込みは送信順に1件ずつGASへ送り(`lib/write-queue.ts`)、同じ明細への連続編集が
  前の変更後の値で照合されるようにします。各書き込みは45秒でタイムアウトし、次の書き込みへ進みます。タイムアウトは失敗確定ではない(GASで反映済みの
  可能性がある)ため、入力欄の復元や失敗扱いはせず「反映されている可能性があります。一覧で確認してください」と
  表示し、その後の再取得で収束させます。
  再取得結果は、取得中にローカル変更があった場合、取得開始時または終了時に未完了の書き込みがある場合、
  取得中に書き込みが完了した場合は画面に適用せず、書き込みがなくなった時点で取り直します。

明細1件の更新・削除は、同じMessageIdを共有する別明細の誤操作を防ぐため、
次をすべて照合します。

- MessageId
- 変更前日付
- 店舗名
- 変更前金額

### カレンダー

- 月単位で移動し、日ごとの収入・支出合計を表示します。
- 選択日の明細一覧を表示し、明細を選ぶと詳細モーダルを開きます。
- 上部の「カレンダー／支出検索」で切り替えます。初期表示はカレンダーで、切り替え中はそれぞれの状態を保持します。
- 月送りスワイプは月ヘッダー・日付グリッド内に限定し、明細・検索・モーダルには適用しません。
  横移動が50px以上かつ縦移動の1.5倍を超えるときだけ月を切り替えます(斜めの縦スクロールでは切り替えない。`lib/gestures.ts`、2026-12-09)。

### 統計

- `/statistics`と`/yahoo/statistics`は共通画面で、初期表示・再訪時とも「全期間」です。
- 「全期間・年・月」を選択できます。年・月の初回値は当年・当月で、過去の期間も指定できます。
- 全期間は最初の明細月から最後の明細月まで、年は1〜12月を月別集計し、月は全日を日別集計します。途中の空白期間は0です。
- 総収入・総支出・収支、収入／支出の棒グラフ＋収支の折れ線、別グラフの累積収支を表示します。
- 累積収支は選択期間の開始前を0として各期間の収支を加算します。グラフのタップで金額を表示し、表でも確認できます。
- 選択期間のカテゴリ別支出（金額・構成比・横棒）を金額降順で表示します。空カテゴリは「未分類」です。
- 全期間では、カテゴリ×年の年間支出表（年は降順、カテゴリは全期間合計の降順、最下行に年合計）も表示します。
- `Income`のみ収入、それ以外は支出として集計します。店舗ランキングは含めません。

### 支出検索

- 初期対象は全期間の全支出で、カレンダーの月・選択日とは独立しています。
- 店舗名・内容の部分一致、開始日・終了日、カテゴリ、最小・最大金額をANDで適用し、入力時に結果を更新します。
- キーワードはNFKCで全角半角を正規化し、前後の空白と英字の大小を無視します。
- カテゴリ候補は対象sourceの登録済み支出から生成し、空カテゴリは「未分類」です。収入は検索対象外です。
- 日付・金額の境界は両端を含み、片側指定もできます。金額は0以上の有限の数値（小数可）で、逆転範囲・不正入力は項目付近にエラーを出し結果を表示しません。
- 「条件をクリア」で全条件と表示件数の上限をリセットします。
- 件数・全検索結果の支出合計を表示し、年を含む日付の降順に店舗名・カテゴリ・金額を50件ずつ表示します。「もっと見る」で次の50件を追加します。
- 結果から共通の明細詳細を開き、編集・削除後も条件を維持して件数・合計・該当結果を再計算します。
- 統計と検索は既存の`useExpenses(source)`を使用します。読み込み・該当なし・取得失敗を区別し、失敗時にはキャッシュを保持して「再取得」を表示します。

### 管理

- 収入・支出を手動登録できます。
- 固定費を追加・削除できます。
- 固定費はGASの日次トリガーで、設定日(月末を超える日は月末)の当月明細として1回だけ追加されます。飛んだ日は同月内で補完します。
- 固定費には任意で「対象の月」(1〜12の複数選択。例 6月・12月)を指定でき、指定した月だけ追加されます。未指定は毎月(2026-12-31から)。
  一覧には「6月・12月 1日」のように、未指定は「毎月 1日」と表示します。同じsourceに同じ名前の固定費は追加できません(§4 `Duplicate name`)。

## 3. データモデル

Spreadsheet IDはGAS Script Property `SHEET_ID`から取得します。
各sourceのData / Config / Fixedは同じ列構成です(§1のデータソース表)。

#### sourceのシート作成(`setupSourceSheets`)

GASエディタから`setupSourceSheets()`を実行すると、レジストリの全sourceについて、存在しないシートだけを
下記の見出し行付きで作成します(Dataは見出しにH列`RowId`を含むため`backfillRowIds()`は不要)。
既存のシートは一切変更しないため冪等で、実際には新しいsource(`Yuki_*`)だけが作られます。
`setupSourceSheets('yuki')`のようにsourceを指定すると、そのsourceだけを対象にします(未知のsourceは例外)。
Script Lock内で実行し、シートを作成したsourceのキャッシュを無効化します。

### Data / Yahoo_Data / Yuki_Data

| 列 | 名前 | 内容 |
| --- | --- | --- |
| A | Date | `YYYY/MM/DD` |
| B | Merchant | 店舗名・内容 |
| C | Amount | 金額 |
| D | Category | カテゴリ。空の場合は表示・集計時に`未分類` |
| E | MessageId | メールID、固定費ID、手動入力ID |
| F | Timestamp | 登録日時 |
| G | Type | `Income`または`Expense`。空やその他は支出扱い |
| H | RowId | 行ごとに一意なID(UUID形式の値)。追加時に採番。既存行は`backfillRowIds()`で採番 |

MessageIdは常に一意とは限りません。同じメールから複数明細を抽出した場合、
複数行が同じMessageIdを共有します。MessageIdはメール取込の重複判定に使うため残し、
行の識別にはRowIdを使います。

RowIdは列番号に依存する既存処理(G列の種別、月次レポート等)を壊さないよう末尾(H列)に置き、
数式ではなく値で書き込みます。明細を追加する全経路(`addTransaction`、固定費の自動登録、
楽天/Olive/JCBのメール取込)で`Utilities.getUuid()`により採番します(いずれも新規行のH列にのみ書き込み)。

H列はUUID形式(`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`)の値だけをRowIdとして扱います。手入力のメモ等が
入っている行はRowId未採番として扱い(一覧の`rowId`にも含めない)、従来の厳密照合で更新・削除できます。

#### RowIdの導入手順

1. GASをデプロイする(新規行からRowIdが付く。既存行はRowId無しのまま従来の照合で動作)。
2. GASエディタから`backfillRowIds()`を1回実行する(Script Lock内でレジストリ全sourceのData
   (Data/Yahoo_Data/Yuki_Data。存在しないシートは0件)を別々に処理し、
   H列が空の行だけ採番、H1が空ならヘッダ`RowId`を書き込み、各sourceのキャッシュを無効化。
   冪等なので再実行しても既存値は変わりません)。
   H列が既に別用途で使われている場合(H1が空でも`RowId`でもない、またはH2以降にUUID以外の値がある)は、
   全シートとも何も書き込まずにエラーで中止します(メッセージはシート名と件数のみ)。
   H列の内容を別の列へ移してから再実行してください。
3. UIをデプロイする(UIはbackfill前でも、旧GASでも動作します)。

シートへ手作業で行を追加した場合は、`backfillRowIds()`を再実行してRowIdを採番します。

### Config / Yahoo_Config / Yuki_Config

| 列 | 名前 | 内容 |
| --- | --- | --- |
| A | 支払い先 | 自動分類に使う部分一致キーワード(NFKC・小文字化して比較。複数一致すれば最も長いキーワードの行、同じ長さなら上の行。2026-12-09から) |
| B | 分類 | カテゴリ |

### Fixed / Yahoo_Fixed / Yuki_Fixed

| 列 | 名前 | 内容 |
| --- | --- | --- |
| A | Type | `Income` / `Expense` |
| B | Name | 明細名 |
| C | Amount | 金額 |
| D | Day | 毎月の登録日 |
| E | Category | カテゴリ |
| F | Months | 対象の月(任意、2026-12-31から)。`6,12`のような1〜12のカンマ区切り(書式なしテキスト)。空は毎月 |

F列は**F1が見出し`Months`のときだけ**読みます(大文字小文字は問わない)。F1が空・別の内容なら全行を毎月として扱うため、
F列を別の用途に使っていたシートや、列を足す前の行は今までどおり毎月です。見出しは人が足す必要はなく、
`addFixedCost`が対象の月つきで追加するときにF1が空なら`Months`を書きます。F1に別の内容がある場合と、F1は空でも
2行目以降のF列に空白以外の値(メモなど)がある場合は、`Months column in use`で何も書きません(見出しを書くとそれらの行が
読めない値になり、毎月の固定費が登録されなくなるため。F列を空けるか別の列へ移してから追加する)。
シートで直接入力する場合は、F1に`Months`を入れ、F列を「書式なしテキスト」にしてから`6,12`と入れます(数値の書式だと`612`に変わることがある)。
1つの月なら数値の`6`でも読めます。`、`・`，`・空白区切りも読みます。読めない値(`612`、日付、`June`、範囲外・重複)の行は
**どの月にも追加せず**、実行ログに警告を出します(一覧では`months: null`)。

### 認証シート(Auth_Users / Auth_Credentials / Auth_Invites / Auth_LineLinks)

GASエディタの`setupAuthSheets()`が作成します(§4「認証API」の運用手順)。列は見出し名で特定するため順序は問いません。
どのシートも、セルの値が`=` `+` `-` `@`で始まらないようにします(表示名・ラベルは入力時に拒否、生成値はその文字で始まらない)。

| シート | 列 | 内容 |
| --- | --- | --- |
| `Auth_Users` | userId, displayName, role, sources, homeSource, epoch, status, createdAt, updatedAt | userIdは`u_`+128ビット乱数(base64url)。roleは`admin`/`member`。sourcesはカンマ区切り。epochは0以上の整数。statusは`active`/`disabled` |
| `Auth_Credentials` | credentialId, userId, publicKey, counter, transports, deviceType, backedUp, label, createdAt, lastUsedAt, revokedAt | credentialId・publicKey(COSE公開鍵)はbase64urlに接頭辞`b64u:`を付けて保存(`-`始まりの値を数式扱いさせないため)。counterは数値。transportsはカンマ区切り。revokedAtが空でなければ失効(行は削除しない) |
| `Auth_Invites` | inviteId, tokenHash, userId, purpose, expiresAt, createdBy, usedAt | tokenHashは招待トークンのSHA-256(小文字16進64桁)。トークン自体は保存しない。purposeは`register`/`recovery`。usedAtが空でなければ使用済みまたは無効化済み |
| `Auth_LineLinks` | linkId, userId, source, codeHash, status, expiresAt, candidateExpiresAt, createdAt, resolvedAt | LINE連携。codeHashは連携コードのSHA-256(16進)。statusは`pending`/`candidate`/`confirmed`/`cancelled`/`replaced`。LINE userId・表示名は保存しない(候補のLINE userIdはScript Cacheに10分だけ保持し、確定したら宛先Propertyにのみ保存) |

日時はISO 8601文字列で書き込みます(シートが日時型に変換しても読めます)。

### 取込済みIDシート(Import_Log)

メール取込(楽天・Vpass・JCB、`reimportVpassSince`を含む)と固定費の自動登録で、明細にしたメールID・固定費IDの記録(IMPROVEMENTS 4-3)。
列は`source`, `id`, `processedAt`。初回の取込時にScript Lock内で自動作成します(列Bは作成時と追記のたびに書式「書式なしテキスト」)。
記録は明細(Data)の書き込みが成功した後に行います(書き込み失敗で取込済み扱いにならない。記録だけ失敗した場合は次回に一度だけ再取込され得る)。
idは同じ`source`の行だけで照合するため、`main`/`yahoo`/`yuki`の記録は互いに影響しません。行は追記のみで、行を消すとそのメール・固定費は次回また取り込まれます。
`ingestEmail`(yuki)は`Ingest_Log`で管理するためこのシートを使いません。

### 取込記録シート(Ingest_Log)

`ingestEmail`の処理済み記録。GASエディタの`setupIngestSheet()`が作成します。列と運用は§5「カード通知の受け付け」。

## 4. API契約

ブラウザは直接GASへアクセスせず、Next.jsの`/api/expenses`を経由します。
Next.jsは`GAS_API_URL`へリクエストを転送します。

### `/api/expenses`(プロキシ)の検査と応答

GET・POSTとも、GASにもキャッシュにも触れる前に次の順で検査します(middlewareとは独立)。

| 検査 | 失敗時 |
| --- | --- |
| セッション(`readSession`。`amr=pwd`は常に無効) | 401 `{ error: 'Unauthorized' }` + Cookie削除 |
| source(省略・`main`・`yahoo`・`yuki`) | 400 `{ error: 'Invalid source' }` |
| POSTのaction ∈ `WRITE_ACTIONS`(GASの`WRITE_ACTIONS`と同一。テストで一致を検査。`auth*`等は不可) | 400 `{ error: 'Unknown action' }` |
| source(省略はmain) ∈ セッションのsources | 403 `{ error: 'Forbidden' }` |
| Vercel`GAS_PROXY_SECRET`と`GAS_AUTH_PROXY_SECRET`が設定済み | 503(GASを呼ばない。actor無しの要求に落とさない) |

- 転送時、クライアントが送った`key`・`authKey`・`actorUserId`・`actorEpoch`は常に除去し、`key`(`GAS_PROXY_SECRET`)・
  `authKey`(`GAS_AUTH_PROXY_SECRET`)・セッションの`actorUserId`/`actorEpoch`を付けます(GETはクエリ、POSTは本文)。
- GETの`unstable_cache`のキーは`['gas-list', タグ, クエリ]`で、クエリはクライアント由来の値から`fresh`とサーバー専用フィールドを
  除いたもの(秘密・actorを含まない)。一覧の内容はsourceだけで決まるため、1つのエントリをそのsourceを読める利用者で共有します
  (権限の検査はキャッシュより前)。epochの失効はキャッシュの5分間、一覧の読み取りに反映されない場合があります(書き込みは即時)。
- GASのエラーの扱い:

| GASの`error` | GET | POST |
| --- | --- | --- |
| `SessionRevoked` | 401 + Cookie削除 | 401 + Cookie削除 |
| `Forbidden` | 403 | 403 |
| `AuthUnavailable` | 503 | 503 |
| その他(`Unauthorized`=設定不備、`Invalid actor`、`Busy`等) | 502 | `{ error }`をそのまま返す(200) |

  いずれもキャッシュせず、上の3つではタグの無効化もしません。ログは秘密値(`GAS_PROXY_SECRET`・`GAS_AUTH_PROXY_SECRET`)を伏せます。
- クライアントは401を受けると`kakeibo_`始まりのlocalStorageを消去して`/login?reason=session`へ移動します(§2「認証」)。

### プロキシ認証(GAS)

GAS Web AppはURLを知っていれば誰でも呼べるため、プロキシとGASで共有シークレットを照合します。

- プロキシ: Vercel環境変数`GAS_PROXY_SECRET`を、GETはGASへのクエリ、POSTは本文に`key`として付与します。
  クライアントが送った`key`は常に削除・上書きし、レスポンス・ログ・`unstable_cache`のキャッシュキーには含めません
  (キーは送信直前にのみ付与)。未設定ならGASを呼ばずに503を返します(2026-12-09から。`/api/auth/*`も`NotConfigured`)。
- GAS: doGetはクエリ`key`、doPostは本文`key`をScript Property`PROXY_SECRET`とSHA-256ダイジェストの全バイト比較(定数時間)で照合し、
  不一致・欠落は`{ "error": "Unauthorized" }`を返します(sourceの検証より前)。
  **`PROXY_SECRET`未設定なら警告ログを出して全て`Unauthorized`**(2026-12-09に移行期間の素通しを削除。`?action=version`・認証系アクションも同じ)。
- GASの`Unauthorized`は、プロキシのGETでは配列以外として502、POSTでは`{ error }`のままUIへ返り失敗として扱われます。
- LINE webhook形式のPOSTはLINEから直接届くため照合対象外ですが、成功応答で無視するだけで明細の読み書きはしません。
  `ingestEmail`は`PROXY_SECRET`の照合より前に分岐し、`INGEST_SECRET`だけで認証します。時間トリガー(関数の直接実行)は影響を受けません。

設定(移行は2026-11に完了。2026-12-09に未設定時の素通しを削除):

- Vercelの**Production**環境の`GAS_PROXY_SECRET`、GASのScript Property`PROXY_SECRET`、GitHub Secret`GAS_PROXY_SECRET`(デプロイ確認用)に同じ値を設定する。
  値は英数字のみの暗号学的乱数にする(例: `openssl rand -hex 32`)。どれかが欠けると一覧・書き込み(Vercel/GAS)またはデプロイ確認(GitHub)が失敗する。
- 値を変えるときは、GASのPropertyとVercelの変数を続けて更新する(間の短時間は`Unauthorized`になる)。

### 利用者の照合(actor、GAS)

設計書`docs/design/2026-11-yuki-and-passkeys.md` §5.7。プロキシはセッションから得た利用者を
GETクエリ/POST本文の`actorUserId`(文字列)と`actorEpoch`(0以上の整数。クエリでは数字列)としてGASへ渡します
(クライアント送信分は除去。プロキシはすべての要求にセッションのactorを付けます。§4「`/api/expenses`(プロキシ)の検査と応答」)。
actorを付けるときは、`key`とは別の秘密`authKey`(Vercel`GAS_AUTH_PROXY_SECRET` = GAS`AUTH_PROXY_SECRET`)も付けます。
現行の`/api/expenses`は本文をそのまま転送して`key`を付け直すため、`key`だけではブラウザが自称したactorと区別できないからです。

GASはdoGet/doPostで`key`照合 → source検証 → actor照合の順に判定し、失敗時は何も読み書きしません。

| 状況 | 応答 |
| --- | --- |
| actorのフィールド(`actorUserId`/`actorEpoch`)が1つでもあり、`authKey`が`AUTH_PROXY_SECRET`と一致しない(欠落・誤り・`AUTH_PROXY_SECRET`または`PROXY_SECRET`未設定を含む) | `{ "error": "Unauthorized" }` |
| `actorUserId`/`actorEpoch`の片方だけ、形式不正(IDは英数字`_-`の1〜64文字) | `{ "error": "Invalid actor" }` |
| actor無し、かつ source が`yuki`(レジストリの`requiresActor`)またはScript Property`AUTHZ_ENFORCE`が`1` | `{ "error": "Forbidden" }` |
| actor無し、`main`/`yahoo`、`AUTHZ_ENFORCE`未設定(`1`以外) | 従来どおり許可(旧UI互換) |
| `Auth_Users`シートが無い・必須列(userId/sources/epoch/status)が無い・読めない | `{ "error": "AuthUnavailable" }`(fail closed) |
| 利用者が存在しない、`status`が`active`以外、`epoch`不一致 | `{ "error": "SessionRevoked" }` |
| sourceが利用者の`sources`に無い | `{ "error": "Forbidden" }` |

- ユーザー表`Auth_Users`(列は見出し名で特定: userId, displayName, role, sources, homeSource, epoch, status,
  createdAt, updatedAt。sourcesはカンマ区切りのsource id)は認証系(G3)が作成・更新し、GASのデータ処理は読むだけです。
  同じuserIdが複数行あれば(形式不正の行を含む)その利用者は信頼しません(全行無視)。
- 解析済みのユーザー表はScript Cacheに、データ一覧と同じ世代方式で保存します
  (世代`kakeibo_auth_users_gen`、表`kakeibo_auth_users_v1_<世代>`、10分)。ヒット時はシートを開きません。
  読み込みはシートを読む前に世代を取得し(無ければ作成)、保存直前に世代が変わっていれば保存しません。
- G3との契約: `Auth_Users`へ書き込む処理は、Script Lockを持ったまま書き込み後に`clearAuthUsersCache()`を呼びます。
  `clearAuthUsersCache()`は`SpreadsheetApp.flush()`で書き込みを確定させてから世代を切り替えるため、
  次の要求から新しいepoch・status・sourcesが効きます(書き込みと並行して読み始めた古い表が残ることはありません)。
  例外は投げず(書き込みは成功済み)、世代の切替に失敗した場合は現世代の表を削除して代替します
  (それも失敗した場合は最大10分古い表が残り得ます)。
- 手作業で編集した場合はGASエディタから`clearAuthUsersCache()`を実行します(実行しなくても最大10分で反映)。
- 時間トリガー・エディタ関数はactor照合の対象外です。
- `AUTHZ_ENFORCE=1`は全利用者がactor付きのUIへ移行した後に設定します(再デプロイ不要、削除で即時に戻せる)。

### 認証API(GAS 認証系アクション)

設計書§3・§5.6。GASはWebAuthnの署名を検証しません。Next.jsサーバーが`@simplewebauthn/server`で検証した結果だけを受け取り、
保存・照合(招待の1回性、チャレンジの1回性、epoch)を行います。すべてPOSTで、本文に`key`が必要です。

- 認証系アクションは`key`(`PROXY_SECRET`)に加えて本文の`authKey`が`AUTH_PROXY_SECRET`と一致する必要があります(定数時間比較)。
  `PROXY_SECRET`・`AUTH_PROXY_SECRET`のどちらかが未設定、または`authKey`の欠落・誤りは`{ "error": "Unauthorized" }`で、
  何も読み書きしません(移行期間の素通しを適用しない)。`authKey`は新しい`/api/auth/*`だけが送り、`/api/expenses`経由では
  届きません(`/api/expenses`のPOSTは`WRITE_ACTIONS`の許可リストに限定され、クライアント由来の`authKey`等は除去される)。
  Next.js側の呼び出しは`lib/gas-auth.ts`の`callGasAuth`(`key`+`authKey`を付けてPOST)に集約します。
  2つの値が同じでも`key`は`authKey`として扱いません(`setupAuthSheets()`が同値・未設定を警告)。値はログに出しません。
- `source`は見ません(データ用のsource検証・actor照合より前に分岐)。
- 書き込みはScript Lock内で状態を読み直してから行い、取得できなければ`{ "error": "Busy" }`です。`Auth_Users`を書き換えたら
  ロック内で`clearAuthUsersCache()`を呼びます(データ側のactor照合に即時反映)。
- 想定外の例外は`{ "error": "AuthError" }`だけを返します(内容はログのみ)。応答・ログに招待トークン・トークンハッシュを含めません。
- 入力形式: `tokenHash`・`challengeHash`は小文字16進64桁(SHA-256)。`credentialId`・`publicKey`はbase64url。
  不正なら何も読み書きせず`{ "error": "Invalid input" }`。actorは`actorUserId`/`actorEpoch`(§「利用者の照合」と同じ形式、欠落・不正は`Invalid actor`)。
- `credential`(検証済みの登録結果): `{ credentialId, publicKey, counter(0〜2^32-1の整数), transports?: ("usb"|"nfc"|"ble"|"internal"|"hybrid"|"cable"|"smart-card")[], deviceType?: "singleDevice"|"multiDevice", backedUp?: boolean, label?: string(1〜40文字、= + - @ で始まらない。省略時「パスキー」) }`。

| action | 用途 | 入力 | 成功時 | 主なエラー |
| --- | --- | --- | --- | --- |
| `authGetAdminUser` | パスワードログイン(移行期間)で管理者行を得る。**U6以降Next.jsからは呼ばない**(GAS側の削除はG5で検討) | なし | `{ success, user: { userId, displayName, role: "admin", sources, homeSource, epoch } }` | `AdminNotFound`(active な admin が0件)、`AdminAmbiguous`(2件以上)、`AuthUnavailable` |
| `authPeekInvite` | 招待の有効性確認(消費しない) | tokenHash | `{ success, purpose, user: { userId, displayName }, credentials: [{ credentialId, transports }] }`(excludeCredentials用) | `InviteInvalid`(存在しない・使用済み・無効化済み・期限切れ・利用者が active でない) |
| `authConsumeInviteAndAddCredential` | 招待の消費とパスキー追加(原子的) | tokenHash, challengeHash, credential | `{ success, user: { userId, displayName, sources, homeSource, epoch } }` | `InviteInvalid`、`CredentialExists`、`ChallengeReused` |
| `authAddCredential` | 再認証済みの本人がパスキーを追加 | actor, challengeHash, credential, bootstrap? | `{ success, credentialCount }` | `SessionRevoked`、`NoExistingCredential`(パスキー0件なのに bootstrap なし)、`BootstrapNotAllowed`(bootstrap は role=admin かつ有効なパスキー0件のときだけ)、`CredentialExists`、`ChallengeReused` |
| `authGetCredential` | ログイン検証用の公開鍵取得。`challengeHash`付きならロック内でチャレンジも記録 | credentialId, challengeHash?(現行のプロキシは常に送る) | `{ success, credential: { credentialId, userId, publicKey, counter, transports }, user: { userId, displayName, sources, homeSource, epoch }, challengeRecorded?, challengeBusy? }`(`challengeRecorded: true`=記録済み。ロックを5秒待っても取れないときは何も記録せず`challengeBusy: true`を返し、呼び出し側が応答後に`authRecordCredentialUse`(challengeHash付き)で記録する) | `CredentialNotFound`(存在しない・失効済み・利用者が active でない)、`ChallengeReused` |
| `authRecordCredentialUse` | 認証成功の記録 | credentialId, counter, challengeHash?(`authGetCredential`で記録済みなら送らない。旧プロキシは常に送る) | `{ success }`(lastUsedAt更新、counterは増えたときだけ更新) | `ChallengeReused`(challengeHash付きのみ)、`CredentialNotFound` |
| `authListCredentials` | 本人の有効なパスキー一覧(公開鍵なし) | actor | `{ success, credentials: [{ credentialId, label, deviceType, backedUp, createdAt, lastUsedAt }] }` | `SessionRevoked` |
| `authRevokeCredential` | 本人のパスキー失効 + epoch+1 | actor, credentialId | `{ success, epoch }` | `SessionRevoked`、`CredentialNotFound`(他人のもの・失効済みを含む) |
| `authBumpEpoch` | 本人の全端末ログアウト(epoch+1) | actor | `{ success, epoch }` | `SessionRevoked` |
| `authCreateLineLinkCode` | LINE連携コードの発行(1人1つ、再発行で旧コード無効) | actor, source? | `{ success, code, source, expiresAt }`(codeはこの応答にだけ含まれる) | `Forbidden`(本人の`lineOptional`のsourceでない、または候補が1つに決まらない)、`SessionRevoked` |
| `authLinkLine` | webhook(Vercelで署名検証済み)からのコード照合。成功しても候補として保留するだけ | code, lineUserId | `{ success }` | `LinkCodeInvalid`(存在しない・期限切れ・使用済み・置き換え済み)、`RateLimited` |
| `authGetLineLinkCandidate` | 本人の連携状態と候補のLINE表示名 | actor | `{ success, status: "none" }` / `{ success, status: "pending", source, expiresAt }` / `{ success, status: "candidate", source, displayName, expiresAt }` | `ProfileUnavailable`、`SessionRevoked` |
| `authConfirmLineLink` | 本人による確定または取り消し | actor, decision(`confirm`/`cancel`) | `{ success, decision }` | `NoCandidate`、`Forbidden`、`SessionRevoked` |

共通エラー: `Unauthorized`、`Invalid input`、`Invalid actor`、`AuthUnavailable`(認証シートが無い・列が無い)、`Busy`、`AuthError`。

#### LINE連携(宛先の設定)

設計書§5.4。宛先にできるのは、本人が持つsourceのうちレジストリで`lineOptional`のもの(現状`yuki`のみ)だけです。
`main`/`yahoo`の宛先(`LINE_DESTINATION_MAIN`/`LINE_DESTINATION_YAHOO`)はWebアクションからは設定できません
(発行時と確定時の両方で確認)。

- コード: 紛らわしい文字(`0 O 1 I l`)を除いた英大文字・数字32種の10文字(約50ビット)。GASが`newRandomBytes()`で生成し、
  ハッシュだけを保存します。有効10分、1回限り。照合は前後の空白を除き大文字にしてから行います。
- `authLinkLine`はScript Lock内で次の順に判定します。超過・ブロック中の試行は照合せず`RateLimited`です。
  - そのLINE userIdの直近10分の照合失敗が3回以上(そのLINE userIdだけをブロック)
  - そのLINE userIdの直近10分の試行が5回以上
  - 全体の直近10分の試行が20回以上
  - カウンタはScript Cache(キーはLINE userIdのハッシュ)。Cacheが使えないときは拒否します。
- 照合に成功すると、LINE userIdを候補としてScript Cacheに10分保持し、Auth_LineLinksを`candidate`にします。宛先Propertyはまだ変わりません。
- 本人が`authGetLineLinkCandidate`で表示名(LINEプロフィールAPI、`LINE_CHANNEL_ACCESS_TOKEN`使用)を確認し、`authConfirmLineLink`で
  `confirm`したときだけ宛先Property(`LINE_DESTINATION_YUKI`)を設定し、確認メッセージをpushします。`cancel`は候補とコードを破棄します。
- 失敗回数は(設計書の初版の「コードごと・3回で全コード失効」ではなく)LINE userIdごとに数えます。初版の方式では、公式アカウントの
  友だちなら誰でも誤ったコードを3回送るだけでYukiのコードを失効させられるためです。総当たりは50ビットのコードと全体20回/10分の制限で防ぎます。
- ログ・シート・応答に、連携コード(発行応答を除く)・LINE userId・表示名(候補取得の応答を除く)・トークンを出しません。

- 招待: 有効期限は24時間(管理者の`recovery`招待は10分)。1回限りで、消費はロック内で未使用・期限・利用者を再確認します。
  同じ利用者に新しい招待を発行すると、その利用者の未使用の招待はすべて無効になります。
- チャレンジの再利用防止: 状態の確認を通った要求だけが、ロック内で`challengeHash`をScript Cache(`kakeibo_auth_challenge_<hash>`、5分)に記録します。
  記録済みなら`ChallengeReused`で何も書き込みません(招待も消費しない)。Script Cacheが使えない場合は記録せず続行し(ログ)、
  Next.js側の署名付き5分チャレンジCookieが残りの防御です。
- 他人に対する操作(招待発行、利用者の追加・無効化、他人のパスキー失効・epoch更新)はWebアクションに存在せず、エディタ関数だけで行います。

#### 認証の運用(GASエディタ関数)

エディタの実行ボタンは引数を渡せないため、計画済みの操作には引数なしの関数を用意しています。

| 関数 | 用途 |
| --- | --- |
| `setupAuthSheets()` | 認証シートの作成と管理者行(role=admin、sources=main,yahoo、epoch 0)の作成。冪等(admin行が既にあれば作らない)。`AUTH_PROXY_SECRET`の未設定・`PROXY_SECRET`との同値を警告 |
| `addYukiUser()` = `addUser('Yuki', ['yuki','main'], 'yuki')` | 利用者の追加(role=member)。同じ表示名・role・sources(順不同)・homeSourceの利用者が既にあればそのuserIdを返す(冪等)。表示名が同じで属性が違う場合、未知のsource、homeSourceがsources外はエラー |
| `createYukiRegisterInvite()` / `createYukiRecoveryInvite()` / `createAdminRecoveryInvite()` = `createInvite(user, purpose)` | 招待の発行。URL `<APP_ORIGIN>/invite#<token>` は**実行ログにのみ**出力。戻り値・シートにトークンは残らない |
| `bumpAdminEpoch()` = `bumpEpoch(user)` | 全端末ログアウト(epoch+1) |
| `disableUser(user)` | 利用者の無効化(epoch+1) |
| `revokeCredential(user, credentialIdPrefix)` | パスキーの失効(完全なIDまたは8文字以上の一意な前方一致)+ epoch+1 |
| `listUsers()` | 利用者とパスキー(IDの先頭12文字、ラベル、日時)を実行ログへ。公開鍵は出さない |
| `clearAuthUsersCache()` | `Auth_Users`を手作業で編集した後に実行 |

`user`はuserIdまたは表示名(完全一致。同名が複数あればエラー)。引数が必要な関数を一時的に実行する場合は、
エディタ上で呼び出し用の関数を一時的に追加して実行し、終わったら削除します(リポジトリの`gas/コード.js`が正本のため次のデプロイで消えます)。
招待URLにはScript Property`APP_ORIGIN`(`https://<本番ドメイン>`、パスなし。開発時は`http://localhost:3000`)が必要です。

初回の手順(GASデプロイ後):

1. Script Propertyに`AUTH_PROXY_SECRET`(`PROXY_SECRET`とは別の英数字の暗号学的乱数。例`openssl rand -hex 32`)と`APP_ORIGIN`を設定する。
   旧UIは`authKey`を送らないため、設定しても既存の動作は変わりません。Vercelには同じ値を`GAS_AUTH_PROXY_SECRET`として設定する(U2)。
2. `setupAuthSheets()` → `setupSourceSheets()` → `addYukiUser()` → `listUsers()`で内容を確認する。実行ログに警告が無いことも確認する。
3. 最初に`createInvite`系を実行した後、`Auth_Invites`の`expiresAt`セルを一度開き、値の型(文字列のままか、シートが日時型に変換したか)と
   表示されている日時が「発行時刻 + 24時間(管理者の`recovery`は10分)」になっていることを確認する。続けて`authPeekInvite`相当の動作
   (UIの`/invite`を開く等)で期限内は有効と判定されることを確認する。日時型に変換されていても判定は動作する設計ですが、
   スプレッドシートのタイムゾーン設定による表示のずれが無いかをここで確認します。

乱数: Apps Scriptの`Utilities.getUuid()`は暗号学的乱数であることが公式に明記されていないため、UUID 4つ・時刻・`Math.random()`を連結して
SHA-256を通した32バイトを使います(入力のうち最も予測困難なものと同等以上の予測困難性)。招待トークンは256ビット(base64url 43文字)、
userId・inviteIdは128ビットです。

### GET

- `GET /api/expenses`: 対象sourceの明細一覧
- `GET /api/expenses?source=yahoo`: 個人用明細一覧
- `GET /api/expenses?action=getFixedCosts[&source=yahoo]`: 固定費一覧

ブラウザは受け取った明細を`normalizeExpenses`(`lib/expense-analysis.ts`)で整えます(2026-12-09、IMPROVEMENTS 6-2): 金額は数値か`"1,200"`・`"¥1,200"`のような文字列を数値に、
店舗名・カテゴリ・idは文字列に、日付は`YYYY/MM/DD`にそろえ、実在する日付か有限の金額が無い行は表示・集計から除きます(シートの行は変えない)。端末キャッシュの読み込みにも適用します。
除いた行は画面のどこにも出ず通知もしないため、日付・金額が読めない行はスプレッドシート側で直してください。

GAS直接(プロキシ非経由、デプロイ確認用): `?action=version` → `{ "build": "<commit SHA または dev>" }`(認証対象)。

`source`はGET/POST共通で、GASはレジストリの`main`(家庭用)・`yahoo`(個人用)・`yuki`(Yuki用)と、
旧クライアント互換の省略・空文字(=`main`)を認識します。
- `actor`無しの要求(現行UI)で読み書きできるのは省略・空文字・`main`・`yahoo`です(`AUTHZ_ENFORCE`未設定時)。
- `yuki`は常に`actor`必須です。`actor`無しではGET/POSTとも`{ "error": "Forbidden" }`を返し、何も読み書きしません。
  `actor`付きの要求は次節「利用者の照合(actor)」の判定に従います。
- それ以外(`Yahoo`等の表記ゆれ、文字列以外を含む)は`{ "error": "Invalid source" }`を返し、何も読み書きしません。
- 「省略=main」の解釈はWeb App入力(`doGet`/`doPost`)だけで、GAS内部の関数(シート・キャッシュキー・宛先の解決)は
  sourceの明示を必須とし、省略・未知は例外にします。
Next.jsプロキシはGASを呼ぶ前に検証し、省略・`main`・`yahoo`以外(空文字を含む)は
HTTP 400 `{ "error": "Invalid source" }`を返します。

GAS一覧の応答は配列のみ正常です。プロキシは配列以外(GASの`{ error }`、非JSON、非200)を
HTTP 502 `{ "error": "Bad Gateway" }`で返し、キャッシュしません。

GETに`fresh=1`を付けると、プロキシはNext.jsのキャッシュを使わずGASを直接読みます(認証・source検証は
同様に先に行い、`fresh`はGASへのクエリにもキャッシュキーにも含めません)。書き込み完了後の再取得、
書き込みと重なって破棄した取得の取り直し、手動の再取得(明細・固定費)で使用し、起動時の取得は使用しません。
APIルートの`maxDuration`は60秒です(クライアントの書き込みタイムアウト45秒より長い)。

### POST actions

| action | 更新範囲 | 主な入力 |
| --- | --- | --- |
| `addTransaction` | 対象sourceへ明細1件追加 | date, merchant, amount, category, type |
| `deleteTransaction` | 対象sourceの明細1件削除。date/merchant/amountを渡すと厳密照合、id のみなら旧来の先頭一致 | id, [date, merchant, amount], [rowId] |
| `updateTransactionDate` | 対象sourceの厳密一致明細1件の日付更新 | id, currentDate, merchant, amount, date, [rowId] |
| `updateTransaction` | 対象sourceの厳密一致明細1件の金額・店舗名・カテゴリ更新(いずれか1つ以上) | id, currentDate, currentMerchant, currentAmount, [amount, merchant, category], [rowId] |
| `updateCategory` | カテゴリ共有グループ(`main`+`yahoo` / `yuki`)のうち利用者が権限を持つsourceの同一店舗カテゴリとConfig更新(下記) | merchant, category |
| `addFixedCost` | 対象sourceへ固定費1件追加 | type, name, amount, day, category, [months] |
| `deleteFixedCost` | 対象sourceの固定費1件削除。type/name/amount/dayを渡すと照合削除(idの行が一致すればその行、しなければ全行から最初の一致行、なければ`Fixed cost not found`)。monthsは送ったときだけ照合に使う。idのみなら旧来の行番号指定 | [id], [type, name, amount, day, category, months] |

上の表がプロキシ経由で呼べる`WRITE_ACTIONS`のすべてです。GASには別に、中継スクリプト専用の`ingestEmail`(`INGEST_SECRET`で認証、
プロキシ非経由、`PROXY_SECRET`の照合より前に分岐)があります(§5「カード通知の受け付け」)。

入力の検証と数式の無効化(2026-12-09、IMPROVEMENTS 7-2。書き込み前に検証し、不正なら何も書かずにエラー):

- `addTransaction`: dateは実在する`YYYY/MM/DD`(`-`区切り可。`YYYY/MM/DD`に正規化して保存)以外は`Invalid transaction date`、
  amountは0より大きい有限の数(数値文字列可)以外は`Invalid amount`、merchantは空白のみ・201文字以上なら`Invalid merchant`、
  typeは省略(=`Expense`)・`Expense`・`Income`以外は`Invalid type`、categoryは文字列・200文字以内以外は`Invalid category`。
  収入でcategoryが空なら`未分類`。
- `addFixedCost`: typeとamountは上と同じ、nameは空・201文字以上なら`Invalid name`、dayは1〜31の整数(数値文字列可)以外は`Invalid day`。
  monthsは任意で、1〜12の整数の配列(数字の文字列可)か`"6,12"`のような文字列。省略・`null`・空文字・空配列は毎月(F列に何も書かない)。
  範囲外・整数以外・重複・13個以上・それ以外の型は`Invalid months`。12か月すべては毎月(空)に正規化します。
  昇順に並べて`6,12`の形でF列に書式なしテキストとして保存します。
  同じsourceのFixedシートに、前後の空白を除いて同じ名前(B列)の行が既にあれば`Duplicate name`(旧UIからの追加も同じ)。
  固定費の明細ID`fixed_<YYYYMM>_<名称>_<source>`は名前で決まり、同名が2行あると同じ月に1行しか入らないためです
  (例: 毎月の「NISA」(支出3万円)と、6月・12月10日の「NISA取り崩し」(支出180,000円)は別の名前にする)。IDの書式は既存データと`Import_Log`の互換のため変えません。
  シートを直接編集して既に同名の行がある場合は、上の行だけを追加し、実行ログに警告を出します。
- `updateTransaction`: categoryは上と同じ、merchantは201文字以上も`Invalid merchant`。
- `updateCategory`: merchant(空・201文字以上)は`Invalid merchant`、category(空・200文字超)は`Invalid category`。
- `= + - @`で始まる文字列(店舗名・カテゴリ・固定費名、取込メールの店舗名、固定費の自動登録で写す名称・カテゴリ)は、先頭に`'`を付けて書き込みます。
  Sheetsは文字列として保存し、`'`は値に含めずに返すため、一覧・照合は入力どおりの値で動きます。

GASはJSONで`{ success: true, ... }`または`{ error: "..." }`を返します。
全書き込みactionはScript Lock内で行を読み直して照合してから書き込みます。20秒以内に
ロックを取得できない場合は何も変更せず`{ "error": "Busy" }`を返します(クライアントは失敗として扱う)。
Next.js POSTプロキシは、固定費系actionは`fixedCosts`タグ、それ以外は`expenses`タグを
完了後に再検証します(`revalidateTag(tag, { expire: 0 })`)。

`deleteFixedCost`はUIから`id`と照合フィールド(type/name/amount/day/category)を送ります。対象の月に対応したUIは
一覧で受け取った`months`(配列)も送り、GASは並び順を問わず行のF列と比べます(空配列は毎月の行に一致)。
`months`が無い・`null`の要求(旧UI、一覧で読めない値だった行)は月を照合せず、従来どおり削除できます。不正な`months`は`Invalid months`。

固定費一覧(GET `getFixedCosts`)の各要素は`id`、`type`、`name`、`amount`、`day`、`category`に加え、
`months`(昇順の数値配列。`[]`は毎月、`null`はF列が読めず追加されない行)を含みます。旧UIは`months`を無視します。

`updateCategory`の対象source = 要求sourceのカテゴリ共有グループ ∩ actorの`sources`
(actor無しの旧クライアントはグループ全体)。対象sourceのDataとConfigだけを書き換え、対象sourceのキャッシュだけを無効化します。

| 実行者(sources) | 要求source | 書き換えるData / Config | 無効化するキャッシュ |
| --- | --- | --- | --- |
| actor無し(現行UI) | `main`または`yahoo` | `Data`・`Yahoo_Data` / `Config`・`Yahoo_Config` | main, yahoo(従来どおり) |
| 管理者(main, yahoo) | `main`または`yahoo` | `Data`・`Yahoo_Data` / `Config`・`Yahoo_Config` | main, yahoo |
| Yuki(yuki, main) | `main` | `Data` / `Config`のみ(`Yahoo_*`は変更しない) | main |
| Yuki(yuki, main) | `yuki` | `Yuki_Data` / `Yuki_Config`のみ | yuki |
| 管理者 / actor無し | `yuki` | (`Forbidden`) | — |

明細一覧(GET)の各要素は`id`(MessageId)、`date`、`merchant`、`amount`、`category`、`type`に加え、
H列に値があれば`rowId`を含みます(空なら省略)。

単一明細の更新・削除で`rowId`(文字列)を渡すと、Script Lock内でH列が一致する行を探し、
既存の照合値(MessageId・日付・店舗名・金額/変更前値)も一致する場合だけ更新・削除します。
RowIdが一致しても内容が違えば`Transaction not found`です(別の行へはフォールバックしない)。
シートにそのRowIdが無い場合は、RowIdが無い行(未backfill、またはH列がUUID以外)の中だけで従来の厳密照合を行います。
`rowId`を送らない旧クライアントは従来どおりです。UUID形式でない`rowId`は`Invalid rowId`です。
UIは単一明細の全書き込みで`rowId`を既存フィールドと一緒に送ります(旧GASは`rowId`を無視します)。

### 既知制約

- `deleteTransaction`はid(MessageId)のみで呼ばれた場合に限り、旧クライアント互換として
  先頭一致行を削除します。現行UIは常にdate/merchant/amountを送り厳密照合します。
- `deleteFixedCost`は照合フィールドが無い場合に限り、旧クライアント互換としてidを行番号として
  扱います。idは0以上の整数(数値または数字のみの文字列)で範囲内である必要があり、
  それ以外はエラーを返します。ヘッダ行は削除しません。

## 5. 自動処理

### メール取込

`runEmailExtraction()`がカード通知メールを読み取り、重複MessageIdを除外して追加します。
重複判定と追加はScript Lock内で行い、ロックを取得できない回は追加せずログを残して次回に持ち越します。
重複判定は「対象シートの列EにMessageIdがある」または「`Import_Log`に同じsourceで記録済み」のどちらかで、明細にしたメールのIDは`Import_Log`に記録します
(利用者が削除した明細が、`newer_than:5d`の範囲内の次回取込で復活しないため。2026-12-09、IMPROVEMENTS 4-3)。
`Import_Log`導入前に取り込まれた行は、次に同じメールが検索に掛かったときにIDだけ記録します(導入前に削除済みの明細は、5日以内のメールなら一度だけ戻り得ます)。
明細が0件のメールは記録しません(パーサ修正後に取り込めるように)。
Vpassの通知に「ご利用日時」があるのに1件も読めなかったときは、通数だけを実行ログに警告します(形式変更の早期発見。IMPROVEMENTS 8-3)。

| 通知元 | 保存先 |
| --- | --- |
| 楽天カード | `Data` |
| Vpass / Olive | `Yahoo_Data` |
| JCBショッピング通知 | `Yahoo_Data` |

#### 三井住友カード(Vpass / Olive)

検索: `from:statement@vpass.ne.jp subject:利用のお知らせ`(トリガーは`newer_than:5d`)。本文は`parseVpassEmail`が新旧どちらの形式も読み、
同じ`{ date: 'YYYY/MM/DD', merchant, amount }`の配列を返します(新形式で1件以上取れればそれを、取れなければ旧形式を使う)。

- 新形式(2025-03以降のHTMLメール。`parseVpassBody`): 「ご利用日時：YYYY/MM/DD HH:MM」ごとに1明細。日時は日付部分だけを使い、月日は2桁にそろえます。
  その後ろから最初の「<数字>円」(後ろが空白か行末のもの。店名中の「100円ショップ」は金額とみなさない)までを店名、その数字を金額とします。
  改行の位置(日時・店名・金額が別の行/同じ行)、表の区切り`|`、HTMLタグの残り(`<br>`等は改行扱い)、`&nbsp;`等の実体参照、
  NBSP・全角空白、全角数字・全角カンマ、転送メールの前置き(「転送されたメッセージ」「差出人: …」)を許容します。
  1通に複数の「ご利用日時」があればすべて取り込みます。日時と金額の間の「ご利用カード：」のようなラベル付きの行は店名に含めません。
  - 店名末尾の利用区分(`（買物）`・`（ショッピング）`・`（公共料金）`・`（公共料金等）`)は除去します。旧形式の「◇利用先：」の店名には区分が付かないため、
    新旧で同じ店名にそろえるためです(`updateCategory`は店名の完全一致で書き換える。Configのキーワードは部分一致なのでどちらでも分類される)。
    それ以外の括弧(例:`（新宿店）`)は店名の一部として残します。
  - 金額0円・月日が不正・店名が空/100文字超の明細は取り込みません。
  - 純粋関数(Apps Scriptのサービスを使わない)です(`ingestEmail`のパーサ対応表からも呼べるように保つ。下の「カード通知の受け付け」)。
- 旧形式(`parseOliveBody`、変更なし): 「◇利用日：」「◇利用先：」「◇利用金額：」。
- エディタ関数:
  - `previewVpassReimport('YYYY/MM/DD')`(引数なし`previewVpassReimport202503()`): 下の再取込と同じ判定を**書き込まずに**行い、件数だけをログに出します
    (スレッド・メッセージ数、MessageId一致で取込済みのメッセージ数、解析できた明細数、「ご利用日時」があるのに読めなかった通数、手入力行と日付・金額が一致してスキップする明細数、取り込まれる明細数)。ロックは取りません。
  - `reimportVpassSince('YYYY/MM/DD')`(引数なしの`reimportVpassSince202503()`は2025/03/01から): `after:`で検索した過去の通知を
    100スレッドずつ(最大2000)、**ページごとに**Script Lock内で判定・追記してyahooへ取り込みます。
    - 列EのMessageIdが既にあるメールと、`Import_Log`にyahooで記録済みのメールは本文を読まずにスキップします(何度実行しても二重登録せず、
      利用者が削除した明細も再取込で戻りません。`previewVpassReimport`も同じ判定)。
    - パーサが新形式に対応する前の期間は、Oliveの利用を手入力していた可能性があるため、**メール由来でない既存行**(列EがGmailのメッセージID
      (16進)でも`gm_`(`ingestEmail`の取込行)でもない行: `manual_…`・`fixed_…`・空など。収入行は除く)と**日付・金額が一致する明細はスキップ**して件数を報告します。
      照合は1対1(既存1行は1明細だけを吸収。同日同額が2回で手入力が1行なら1件は取り込む)で、1回の実行の全ページで共有します。
      店名は手入力とカードの表記が揺れるため照合に使いません(同日同額の別の買い物を誤ってスキップし得るが、二重計上より安全側。件数はログで確認できる)。
    - 実行時間: 経過約4.5分(Apps Scriptの上限は6分)でページの区切りで止め、「再実行で続きから」とログに出します。取込済みメールは本文を読まずに
      飛ばすため、再実行で先へ進みます。ロックを取れなければ例外(そこまでの追加は残り、再実行で続きから)。
    - ログは件数だけです。
  - `debugLatestVpassParse()`: 最新の通知1通を解析し、件数・形式(新/旧/なし)・「ご利用日時」ラベルの有無・本文の文字数と、
    明細ごとの「日付あり/店名あり/金額が数値」と読み取り位置の「形」だけをログに出します(値は出さない)。デプロイ後の形式確認用。
    形は、店名につないだ行数・捨てたラベル行数・利用区分を外したか・金額が単独の行か・日時から金額まで4行以上離れているか。
    店名が1行でない、または金額が離れている明細には`CHECK`を付けます(別の行を店名や金額として読んだ疑い。上の yes/no では分からない)。
    0件のときは、決まった語の一覧(`VPASS_HINT_LABELS`)のどれが本文にあるかと「<数字>円」の個数だけを出します。
  - `debugRecentVpassParse(max)`: 最新`max`スレッド(既定20、1〜50)を解析し、通数・新/旧形式・「ご利用日時」があるのに読めない通数・その他・`CHECK`の明細数を
    集計してログに出します(書き込みなし、値は出さない)。最新の1通が利用通知でない場合にも形式を確かめられます。
- 新形式対応後の手順(GASデプロイ後、エディタで): `debugRecentVpassParse()`(「nothing read」と「to CHECK」がどちらも0)→ `previewVpassReimport202503()`
  (件数、とくに手入力一致のスキップ数が想定どおりか)→ `reimportVpassSince202503()`(「NOT complete」なら同じ関数を再実行)→ 個人用の明細を目視確認。
  0でなければ再取込をせず、実行ログ(値は出ない)を見てパーサを直します。
- **注意(転送)**: 時間トリガーの取込の振り分けは送信元だけで決まり、管理者のGmailに届いた通知は上の表の保存先に入ります。
  管理者以外の人のカード通知を管理者のGmailへ転送すると、その明細が管理者の家計簿に混ざるため、**転送しないでください**。
  他の利用者の通知は、利用者自身のアカウントで動く中継スクリプトから`ingestEmail`で受け付けます(次節)。

### カード通知の受け付け(`ingestEmail`)

設計書`docs/design/2026-11-yuki-phase2-card-import.md` §5。利用者(source `yuki`)の Google アカウントで動く中継スクリプトが、
利用者の Gmail のカード利用通知を1通ずつ POST します。時間トリガーの取込(`runEmailExtraction`)は変えません。

- 入口: `doPost`でLINE webhookの判定の直後、`PROXY_SECRET`(`key`)の照合より前に`action === 'ingestEmail'`を分岐します。
  認証は本文の`ingestKey`とScript Property`INGEST_SECRET`の定数時間比較だけです(未設定なら常に`Unauthorized`。`key`・`authKey`では呼べず、
  `ingestKey`で他のactionは呼べない)。`WRITE_ACTIONS`には含めないため、`/api/expenses`(ブラウザ)からは呼べません。
- 受け付けるsourceはコード定数`INGEST_SOURCES`(`yuki`のみ)。`main`・`yahoo`・その他は`Forbidden`。
  `yuki`は`requiresActor`ですが、`ingestEmail`は時間トリガーと同じ機械の経路として actor 照合を通さず、追加だけを行います(読み取り・更新・削除はしない)。
- パーサはScript Property`INGEST_PARSER_<SOURCE>`で選びます。未設定・不明は`Forbidden`。どれを使うか(利用者のカード会社)はリポジトリに書きません。
  値はコード定数`INGEST_PARSERS`のキー(対応する既存の関数):
  `rakuten`(`parseEmailBody`)・`vpass`(`parseVpassEmail`)・`jcb`(`parseJcbBody`)。
- 任意のScript Property`INGEST_SUBJECT_INCLUDES_<SOURCE>`があれば、件名にその語を含まない通知は`InvalidMessage`。From は検査も記録もしません。
  件名・本文は中継スクリプトの申告値で、設定ミスの検出のためだけに使います(`INGEST_SECRET`が漏れた場合の被害は yuki への明細の追加に限られる)。

リクエスト(POST本文):

```json
{
  "action": "ingestEmail",
  "ingestKey": "<INGEST_SECRET>",
  "source": "yuki",
  "dryRun": false,
  "message": { "id": "<64桁の16進(SHA-256)>", "receivedAt": "<ISO 8601>", "subject": "<件名>", "text": "<text/plain>", "html": "<text/html>" },
  "worker": { "name": "card-notice-relay", "version": "<版>" }
}
```

処理(この順):

1. `ingestKey`の照合(`Unauthorized`)→ source(`Forbidden`)→ パーサ設定(`Forbidden`)。
2. 大きさ: `text`・`html`は各200,000文字、件名+`text`+`html`で450,000文字まで(超えたら`TooLarge`)。
3. 形式: `message`がオブジェクト、`id`が64桁の小文字16進、`receivedAt`が日時として読める64文字以内の文字列、`subject`・`text`・`html`が文字列(省略は空)、
   `dryRun`が真偽値(省略可)、件名の語の条件。違えば`InvalidMessage`。
4. レート制限: sourceごとにScript Cacheで10分あたり60回まで(`dryRun`を含む)。超過・キャッシュの失敗は`RateLimited`。
5. 解析: `text`を設定のパーサで読み、0件なら`html`を前処理して読みます。前処理は`<head>`・`<style>`・`<script>`の中身とコメントをブロックごと除き、
   `normalizeVpassText`でタグを改行・空白にします(既存の取込の挙動は変えない)。
   1通で20明細を超える、日付が不正、金額が正の数でない、店名が空・100文字超・制御文字を含む、パーサが例外 → `InvalidMessage`。
   店名が`= + - @`で始まる場合は、数式として評価されないよう先頭に`'`を付けて取り込みます(通知全体は拒否しない)。
6. `dryRun: true`なら`{ success: true, dryRun: true, parsed: n }`(ロックも書き込みもしない)。
7. Script Lock内で: `Yuki_Data`か`Ingest_Log`が無ければ`Forbidden`(設定前)。`Ingest_Log`に同じ`id`があれば`{ success: true, duplicate: true }`
   (明細を消した後に同じ通知が届いても復活しない)。ただし記録が`noItems`の`id`は読み直し(明細を足していないので復活は起きない)、
   明細があれば追加してその記録の行を`added`に書き換え、まだ0件なら何も書かずに`noItems`を返します。記録が無ければ`appendImportedRowsLocked`で追加し(E列の重複除外・RowId採番・`clearCache('yuki')`)、
   `Ingest_Log`に1行記録します。0件なら明細は足さず`noItems`として記録します。ロック不可は`Busy`。
   - 手入力行との照合(**既定では無効**): Script Property`INGEST_MANUAL_MATCH_UNTIL_<SOURCE>`(`YYYY/MM/DD`)があるときだけ、利用日がその日以前の明細を、
     同じ日付・金額の手入力行(メール由来でない・`Income`でない・RowIdあり・まだ使われていない。`fixed_`の固定費を含む)と1対1で照合し、一致した明細は追加しません。
     店名は見ません(Vpassの再取込と同じ規則)。使った行のRowIdを`Ingest_Log`に残し、別の通知では使いません。未設定・日付として不正な値なら照合しません。
     導入直後の数日と過去分の取り直しのためのもので、期間内は同日同額の別の買い物もスキップし得ます。取込の後に手入力した分の二重は防げません。

- 明細の行: A日付(`YYYY/MM/DD`)・B店名・C金額・D分類(`Yuki_Config`、空は`未分類`)・E MessageId `gm_<idの先頭32桁>`・F取込時刻・G `Expense`・H RowId。
  同じ通知の複数明細は同じMessageIdです(単一明細の更新・削除の厳密照合は変えない)。`gm_`で始まる行は、Gmailの16進IDの行と同じくメール由来として扱い(`isMailMessageId`)、`manual_`・`fixed_`と区別します。
- 応答: `{ success: true, parsed, added }`(手入力行との照合が有効な間は`matchedManual`(追加しなかった件数)も付く) / `{ success: true, duplicate: true }` / `{ success: true, parsed: 0, result: 'noItems' }` /
  `{ success: true, dryRun: true, parsed }` / `{ error: 'Unauthorized' | 'Forbidden' | 'InvalidMessage' | 'TooLarge' | 'RateLimited' | 'Busy' | 'IngestError' }`
  (`IngestError`は想定外の例外。詳細は返さない)。
- Next.jsの`expenses`タグは無効化されません(既存のメール取込と同じ。画面への反映は最大5分遅れ)。
- ログは結果コードと件数だけです(件名・本文・店名・金額・id・シークレットは出さない)。

#### `Ingest_Log`シート

列: `id`(64桁)・`source`・`receivedAt`(ISO)・`processedAt`(ISO)・`result`(`added`/`noItems`)・`parsed`・`added`・`workerVersion`
(英数字と`._-`の40文字以内のときだけ。それ以外は空)・`matchedRowIds`(照合で使った手入力行のRowId、カンマ区切り。一致が無ければ空)。件名・差出人・本文・店名・金額は書きません。
形式変更で`noItems`になった通知は、パーサを直した後に同じ通知が再送されれば取り込まれます(中継スクリプトの設定フォーム「処理済みを消して再送」。
再送できるのは直近`LOOKBACK_DAYS`日のメールのうち新しい順に50通まで。その間に手入力した明細は、`INGEST_MANUAL_MATCH_UNTIL_YUKI`を設定しないと二重になります)。行を手で消す必要はありません
(`added`の行を消すと、利用者が削除した明細が再送で戻るので消さないこと)。

#### 設定(GASエディタ)

1. `setupIngestSheet()`: `Ingest_Log`を作り、既にあれば足りない見出し(`matchedRowIds`)だけを足します(冪等)。`INGEST_SECRET`未設定・形式(英数字32〜128文字)・`PROXY_SECRET`/`AUTH_PROXY_SECRET`との同値、
   `INGEST_PARSER_YUKI`の未設定・不明、`Yuki_Data`の欠如を値を出さずに警告します。
2. Script Property`INGEST_PARSER_YUKI`(と任意で`INGEST_SUBJECT_INCLUDES_YUKI`)を設定。
3. `INGEST_SECRET`に英数字の暗号学的乱数(例: `openssl rand -hex 32`)を設定。削除すると以後すべて`Unauthorized`(即停止、再デプロイ不要)。
4. (任意)手入力と重なる期間だけ、`INGEST_MANUAL_MATCH_UNTIL_YUKI`に照合の最終日(例: 導入日の7日後)を設定。期間が過ぎたら削除します。

### 中継スクリプト(`relay/`)

設計書`docs/design/2026-11-yuki-phase2-card-import.md` §4、導入手順は`docs/guides/card-import-setup.md`。家計簿のGAS・Vercelとは別物で、
利用者の Google アカウントのApps Scriptプロジェクト「家計簿取込」に clasp(`@google/clasp@3.4.1`、`npx`で実行)で置きます
(`.github/workflows/deploy.yml`は`gas/`だけを扱い、`relay/`は配置しない。`eslint`と`.vercelignore`の対象外)。

| ファイル | 内容 |
| --- | --- |
| `relay/card-notice-relay.gs` | 取込本体(`relayRun`)と設定フォームのサーバー関数 |
| `relay/settings.html` | 設定フォーム(HtmlServiceテンプレート) |
| `relay/appsscript.json` | スコープ(`gmail.readonly`・`script.external_request`・`script.scriptapp`の3つに固定)、Gmail拡張サービス v1、Webアプリ(`USER_DEPLOYING`・`MYSELF`) |

- 権限: Gmailは拡張サービスの`Users.Messages.list`・`get`・`Attachments.get`だけ(`GmailApp`等の広い権限・書き込み・送信・ラベルは使わない。テストで静的に検査)。
  外への通信は家計簿のWeb AppのURL(`^https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec$`)へのPOSTだけ。
- 取込(`relayRun`、10分ごとの時間主導トリガー): Script Lock(`tryLock(0)`)→ 設定の検証(欠け・形式違いは固定文言の例外)→
  `(<SEARCH_QUERY>) newer_than:<LOOKBACK_DAYS>d -in:trash`を`includeSpamTrash: true`・50件で検索 → 処理済み・保留を除き古い順に →
  `START_DATE`(日本時間の0時)より前と`SUBJECT_INCLUDES`を含まない件名は処理済みにして送らない → 1回20通・約4分まで送る。
  - 本文: multipartの入れ子と`message/rfc822`の中の`text/plain`・`text/html`を集める(添付ファイルの text は読まない)。`attachmentId`だけのパートは`Attachments.get`。
    charsetを正規化(Shift_JIS系 → `Windows-31J`、ISO-2022-JP系 → `ISO-2022-JP`、EUC-JP系 → `EUC-JP`、その他・指定なし → `UTF-8`)して文字列にし、失敗したらUTF-8で読み直す。
  - `id`: `Message-ID`(山括弧と空白を除く)があれば`SHA-256("mid:"+値)`、無ければ`SHA-256("gmail:"+GmailのID)`。
  - 応答: 追加・重複・`noItems` → 処理済み。`dryRun` → 記録しない。`Busy`・`RateLimited`・HTTP 5xx・通信例外 → 記録せず回を打ち切り(次の回に再送)。
    `Unauthorized` → 回を打ち切り固定文言の例外。それ以外(`Forbidden`・`InvalidMessage`・`TooLarge`・`IngestError`・JSONでない等)→ そのメールを保留にして次へ。
    保留が1件以上あれば回の終わりに固定文言の例外(トリガーの失敗通知が利用者に届き続ける)。
  - Gmailの例外: 1通の`get`・`Attachments.get`・本文の組み立てに失敗したらそのメールを保留にして次へ進みます。続けて3通失敗した場合と検索(`list`)の失敗は
    Gmail全体の問題(許可・割当など)とみなし、その3通は保留にせず回を止めて固定文言の例外を投げます(次の回に読み直す)。
  - 処理済み・保留はScript Property`processed`/`held`(GmailのID → 記録時刻)で、`LOOKBACK_DAYS + 7`日で消す。ログと`last_run`は件数・時刻・結果コードだけ。
- Script Properties: `KAKEIBO_GAS_URL`・`INGEST_SECRET`(英数字32〜128)・`SEARCH_QUERY`(必須、500文字以内、`from:`か`subject:`を含む)・
  `START_DATE`(初回保存の日)・`SUBJECT_INCLUDES`(任意、100文字以内)・`LOOKBACK_DAYS`(1〜30、既定7)・`DRY_RUN`(`1`でお試し)・`processed`・`held`・`last_run`。
  具体値はリポジトリに書かず、利用者が設定フォームで入れます。
- 設定フォーム(`doGet`、本人だけが開けるWebアプリ): 乱数トークンを`CacheService.getUserCache()`に10分置いてページに埋め込み、サーバー関数
  (`relayGetStatus`・`relaySaveSettings`・`relayTest`・`relayRetryHeld`・`relayResendProcessed`・`relayStop`・`relayDeleteAll`。`google.script.run`から呼ぶ)はトークンの一致を確認してから動きます。
  POSTの入口(`doPost`)は作らず、`setXFrameOptionsMode`も変えません。ページに出すのは状態(設定済みかどうか・トリガー・お試しモード・最後の実行の件数と時刻・保留の件数)だけで、
  値は返しません。「保存して開始」は状態を読み込めるまで押せません(お試しモードのチェックは状態に合わせ、まだ保存していない初回だけ既定でオン)。空欄の項目は既存の値を保ち、保存のたびに`relayRun`のトリガーを1つに作り直します。「試す」は最新の該当メール1通を`dryRun: true`で送り、件数と応答コードだけを返します。
  「処理済みを消して再送」(確認あり)は`processed`を空にし、次の回から直近`LOOKBACK_DAYS`日の該当メールを送り直します(形式変更で明細なしになった通知の取り直し用。
  家計簿側は取込済みを`duplicate`とし、`noItems`だった通知だけ読み直す。`held`には触らない)。「最後の実行」には明細なしの通数も出します。
  内部の関数は末尾`_`(ページから呼べない)。テンプレートの出力はエスケープされる`<?= ?>`だけで、表示は`textContent`で行います。

### 固定費

`processFixedCosts()`を日次トリガーで実行します。レジストリの全source(main → yahoo → yuki)を順に処理し、
FixedまたはDataシートが無いsourceはロックを取る前にスキップします。1つのsourceで例外が出ても残りのsourceは処理し、
最後に失敗したsource名を含む例外を投げます(トリガーの失敗通知が届く)。
`processFixedCostsForSource(source)`はsource必須です(省略・未知は例外。mainへの既定値はありません)。
IDは`fixed_<YYYYMM>_<名称>_<source>`(従来と同じ書式)で、同月の重複登録を防ぎます。
重複判定と追加はsourceごとにScript Lock内で行い、ロックは最大120秒待ちます。

- 登録日(2026-12-09、IMPROVEMENTS 6-1): 設定日`day`(1〜31の整数。それ以外の行は無視)の当月の日は`min(day, 月末)`です
  (29〜31日指定は短い月の月末に登録)。IDがDataにも`Import_Log`(同じsource)にも無い行を、**登録日の日付で**追加します。
- 対象の月(2026-12-31): F列`Months`(§3)に月がある行は、当月がその中にある月だけ扱います。対象外の月はIDを作らず
  `Import_Log`にも記録しません(その月は行が無いのと同じ)。補完も当月の中だけなので同じ判定です。F列が空・見出しが無い行は毎月です。
  補完は月をまたがないため、月を指定した固定費の登録日がトリガーの失敗などで飛ぶと、次の対象月(半年後など)まで入りません。
  特に29〜31日(月末に寄せる)は月の最終日に失敗すると取り戻せないので、**年数回のものは1〜28日が安全**です
  (管理画面は月を選んで29日以降を選ぶと注記を出します)。飛んだときは手動で明細を追加します。
- 処理済みの日: Script Property`FIXED_COSTS_DONE_<SOURCE>`(例`FIXED_COSTS_DONE_MAIN`、値`YYYYMMDD`)に最後に処理した日を保存し、
  各実行は**その翌日から今日まで**の登録日だけを扱います。トリガーが失敗・ロック待ちで飛んだ日は同月の次の実行で補完され、
  月の途中で追加・名称変更した固定費が過去の日付で登録されることはありません(次の登録日から)。
  同じ日の再実行は今日の分をもう一度扱います(今日追加した今日の固定費は手動の再実行で入る)。前月の日付なら当月1日から、
  未設定(初回)なら今日だけを扱います。月をまたいだ前月末の取りこぼしは補完しません。値はDataの書き込みと`Import_Log`の記録が成功した後に更新します。
- 追加した・既にDataにあるIDは`Import_Log`に記録するため、利用者が削除した固定費の明細は再登録されません。

### 月次LINEレポート

- トリガー関数: `sendMonthlyKakeiboReports`
- 実行予定: 毎月10日 09:00
- 対象期間: 前月
- 送信先: sourceごとにレジストリの宛先Property(`LINE_DESTINATION_MAIN` / `LINE_DESTINATION_YAHOO` /
  `LINE_DESTINATION_YUKI`)。各sourceの明細はそのsourceの宛先にのみ送ります。
- レジストリの全sourceを順に処理します。1つのsourceで失敗しても残りのsourceは送り、
  最後に失敗したsource名を含む例外を投げます(トリガーの失敗通知が届く)。
- 宛先Propertyが未設定の場合: `main` / `yahoo`は従来どおり失敗(`Missing Script Property`)として扱います。
  レジストリで`lineOptional`の`yuki`だけは、LINE連携前を想定して警告ログを残して送信をスキップします。
  いずれの場合も他sourceの宛先へ送ることはありません。
- 内容: 収入、支出、収支、前月比、カテゴリ別支出、高額支出トップ5

LINE webhook形式のPOSTは、メール転送や家計簿更新をせず成功応答で無視します。

## 6. キャッシュ

| レイヤー | 方式 | 無効化 |
| --- | --- | --- |
| Browser | source別localStorage | `useExpenses.refresh()`とバックグラウンド取得で更新 |
| Next.js | `unstable_cache`(`expenses`/`fixedCosts`タグ、クエリ別キー)、5分再検証。GASへの生fetchは`no-store`。`fresh=1`は迂回 | POST完了後に`revalidateTag(tag, { expire: 0 })` |
| GAS | source・data/fixed別Script Cache、6時間 | GAS書き込み成功後に`clearCache(source)` |

GAS Script Cacheはsourceごとの世代トークン`kakeibo_{main|yahoo|yuki}_gen`(data/fixed共通、
Web Appのsource省略・空文字は`main`に正規化してから使う。キー生成は正規化済みのsourceのみ受け付け、
省略・未知は例外)を持ち、一覧は`<key>_<gen>_chunks`(チャンク数)と
`<key>_<gen>_0`〜(本体)に分割して`putAll`で保存します(`<key>`は`kakeibo_{src}_{data|fixed}`、
値の100KB上限対策、最大30チャンク)。

- 読み込みは現在の世代のキーだけを見ます。チャンクが1つでも欠けたらミス扱いでシートから読み直します。
- doGetはシートを読む前に世代を取得し(無ければ新規作成)、保存直前に世代が変わっていれば保存しません。
  書き込み前に読み始めた古い一覧がキャッシュに残ることはありません。
- `clearCache(source)`は`SpreadsheetApp.flush()`でシート書き込みを確定させてから世代を更新して
  既存キャッシュを無効化し、旧世代のチャンクと旧形式の単一キーをベストエフォートで削除します。
- `clearCache`は例外を投げません。書き込み成功後に無効化が失敗しても書き込みは`success`を返し
  (UIの再送による二重登録を防ぐ)、警告ログを残します。世代更新に失敗した場合は
  現世代のチャンクと旧形式キーの削除で代替します(これも失敗した場合は最大6時間古い一覧が残り得ます)。
- 保存失敗はログのみで一覧取得は成功させます。

Next.jsのGETは`unstable_cache`の中でGAS応答を検証し、配列以外なら例外にします。`unstable_cache`は
コールバックが正常に返った結果だけを保存するため、エラー応答はキャッシュに残りません
(fetchキャッシュは200応答を非同期に保存し、後からの`revalidateTag`では確実に消せないため使わない)。
書き込み前にGASを読み始めたGETが、POSTの`revalidateTag`より後に`unstable_cache`へ保存すると、
その古い一覧は有効扱いのまま残り得ます。このため書き込み後の再取得は`fresh=1`でGASを直接読み
(GAS側は世代トークンで古い一覧を返さない)、キャッシュの有効期間を5分に抑えています。

書き込み機能を追加する場合、影響する全キャッシュの更新または無効化が必要です。

## 7. 設定と秘密情報

### Vercel環境変数

- `APP_PASSWORD`: **不要(削除してよい)**。移行期間の共有パスワードで、U6以降どのコードも参照しない(残っていてもパスワードログインは404、`amr=pwd`のセッションは無効)
- `SESSION_SECRET`: 暗号学的乱数32バイトを64文字の16進数で設定する、サーバー専用の署名鍵。パスワードから生成せず、ソース・ログには保存しません。本番デプロイ前に設定が必要です。ローカル開発でも独立した鍵を環境変数に設定します。
- `GAS_API_URL`
- `GAS_PROXY_SECRET`: GASとの共有シークレット(プロキシ認証)。GASの`PROXY_SECRET`と同じ値。**必須**(未設定の間`/api/expenses`は503、`/api/auth/*`は`NotConfigured`)。
- `WEBAUTHN_RP_ID`: パスキーのRP ID(本番ドメインのホスト名。`vercel.app`は不可で完全なホスト名。ローカルは`localhost`)。秘密値ではない
- `WEBAUTHN_ORIGIN`: パスキーの期待するorigin(`https://<本番ドメイン>`。ローカルは`http://localhost:3000`)。秘密値ではない。
  `WEBAUTHN_RP_ID`と合わせて未設定・不正の間はパスキーのAPIがすべて503(§2「パスキー」)。RP IDを変えると登録済みのパスキーは使えなくなる
- `LINE_CHANNEL_SECRET`: LINEチャネルシークレット(webhookの署名検証)。秘密値。未設定の間`/api/line/webhook`は503
- `LINE_CHANNEL_ACCESS_TOKEN`(任意): 設定時のみ、webhookで連携コードが一致したときにLINEへ返信する。秘密値(GASの同名Propertyと同じ値)。
  未設定でも連携は動作する(返信しないだけ)
- `GAS_AUTH_PROXY_SECRET`: GASの`AUTH_PROXY_SECRET`と同じ値(`authKey`)。`/api/expenses`(actor付きの全要求)と`/api/auth/*`(認証系アクション)が送る。
  未設定の間、`/api/expenses`は503(UIリリース前に設定が必要。設計書§7.2)

### GAS Script Properties

- `SHEET_ID`
- `APP_ORIGIN`: 招待URLの生成に使うアプリのオリジン(`https://<本番ドメイン>`、パスなし)。`createInvite`系の実行に必須。秘密値ではない
- `LINE_CHANNEL_ACCESS_TOKEN`
- `LINE_DESTINATION_MAIN`
- `LINE_DESTINATION_YAHOO`
- `LINE_DESTINATION_YUKI`: Yuki の月次レポート宛先(LINE userId)。任意。未設定の間は yuki の月次レポートを送らない。
  通常は手で設定せず、Yuki 本人の LINE 連携(`authConfirmLineLink`)で設定される
  (値の設定方法は設計書 §5.4 の LINE 連携。G4 で実装予定)
- `AUTHZ_ENFORCE`: `1`で全データ要求にactorを必須にする(未設定・`1`以外は移行期間: actor無しのmain/yahooを許可)。秘密値ではない
- `AUTH_PROXY_SECRET`: 認証系アクションとactor付き要求の`authKey`を照合する共有シークレット。`PROXY_SECRET`とは別の値にし、
  Vercelの`GAS_AUTH_PROXY_SECRET`と同じ値にする。未設定の間は認証系アクションとactor付き要求がすべて`Unauthorized`
- `FIXED_COSTS_DONE_MAIN` / `_YAHOO` / `_YUKI`: 固定費の処理済みの日(`YYYYMMDD`)。GASが自動で書く(人が設定しない。消すと次回は当日分だけ)。秘密値ではない
- `PROXY_SECRET`: **必須**。プロキシ認証の共有シークレット(Vercelの`GAS_PROXY_SECRET`と同じ値。未設定時はWeb Appへの要求がすべて`Unauthorized`。LINE webhookと`ingestEmail`を除く)
- `INGEST_SECRET`: `ingestEmail`の`ingestKey`を照合する取込専用シークレット(英数字32〜128文字の乱数。`PROXY_SECRET`・`AUTH_PROXY_SECRET`とは別の値)。
  同じ値を利用者が中継スクリプトの設定フォームに入れる。未設定の間は`ingestEmail`がすべて`Unauthorized`(§5「カード通知の受け付け」)
- `INGEST_PARSER_YUKI`: yuki の通知を読むパーサ名。未設定・不明は`Forbidden`。秘密値ではないが利用者の具体なのでリポジトリに書かない。
  値は`INGEST_PARSERS`のキー(§5「カード通知の受け付け」)
- `INGEST_SUBJECT_INCLUDES_YUKI`(任意): yuki の通知の件名に必ず含まれる語。リポジトリに書かない
- `INGEST_MANUAL_MATCH_UNTIL_YUKI`(任意、`YYYY/MM/DD`): 利用日がこの日以前の通知の明細を手入力行と照合し、一致すれば追加しない。未設定なら照合しない(既定)。秘密値ではない

実値はリポジトリ、テスト、ドキュメントへ保存しません。

## 8. テストとデプロイ

### 必須検証

```bash
npm test
npm run lint
npm run build
```

GASの変更には、VM sandboxを使う`test/gas-*.test.mjs`で回帰テストを追加します。
主要UI契約の回帰は`test/*.test.mjs`で確認します。

パスキーのAPIは`test/passkey-routes.test.mjs`で、ソフトウェア認証器(`test/helpers/soft-authenticator.mjs`: Nodeの`crypto`で
ES256鍵を生成し、attestation(`none`)・assertionを実際に組み立てて署名する。`@simplewebauthn/server`はモックしない)と
認証APIの契約に従うメモリ上のGAS(`test/helpers/fake-gas-auth.mjs`)で検証します。チャレンジCookieは`test/webauthn-challenge.test.mjs`。

集計・検索の純粋関数は`test/expense-analysis.test.mjs`で検証します（TypeScriptを直接実行できるNode.js 22.18以降）。
ブラウザー回帰は実データを使わず全明細APIを架空データに差し替えます。
`npm run build`後に`npm run test:e2e`を実行します。テストが一時的なローカルサーバーと
架空のGAS接続先を起動し、実行ごとに生成する署名鍵・GAS用の秘密値・招待トークンをメモリ内だけで使用して終了時に停止します。
インストール済みChromeを一時プロファイルのヘッドレスで使用し、`PLAYWRIGHT_CHANNEL`で他のChromium系に変更できます
(仮想認証器にChrome DevTools Protocolを使うためChromium限定)。WebAuthnのRP IDにIPアドレスは使えないので`localhost`で起動します。

- Node側(ソフトウェア認証器): 未認証・旧形式・改ざん・期限切れCookieの拒否、認証前にGASを呼ばないこと、廃止したパスワードログインの404、
  未登録・署名の合わないパスキーの拒否、パスキーでの正規ログインとCookie属性、アプリロック(セッションCookieだけでは開けない)、
  GASへのリクエストに秘密値が、明細APIにはさらに利用者が付くこと。
- ブラウザー側(仮想認証器): 招待リンクからの登録 → ログアウト(自動でログインし直さない)→ ログイン画面の自動開始でログインし元の画面へ戻ること。

両sourceの統計・検索・編集・削除・認証と、320×568／390×844／844×390のモーダル操作を検証します。
E2EはCI(`deploy.yml`)では実行しません。認証・画面を変えたら手元で実行します。iPhoneのSafari・ホーム画面アプリ・Face IDの挙動は対象外です(設計書§8.6)。

### デプロイ(`.github/workflows/deploy.yml`)

`main`へのpush(または手動の`workflow_dispatch`)1回で、次の順に実行します。
同時実行は1本に制限します(`concurrency`、実行中のデプロイは取り消さない)。

1. **test**: `npm ci` → `npm test` → `npm run lint` → `npm run build`(Node.js 24)。
2. **gas**(testの成功後):
   - 稼働中のGAS Web Appに`?action=version`を問い合わせ、返ったビルドID(commit SHA)と今回のcommitの間で
     `gas/`に差分がある場合だけデプロイします(ビルドID不明・祖先でない場合もデプロイ。
     `workflow_dispatch`の`force_gas`で強制可)。直前のpushではなく稼働中のビルドと比べるので、
     待機中の実行が後続pushに置き換えられてもGAS変更を取りこぼしません。
   - デプロイ時は`gas/コード.js`の`const GAS_BUILD = 'dev';`をcommit SHAに置換してから
     `clasp push` → 既存デプロイIDへ`clasp deploy`(URLは不変)し、`?action=version`が
     そのSHAを返すことを確認します(最大約1分リトライ)。確認できなければ失敗し、Vercelへは進みません。
   - 問い合わせは`scripts/gas-build.mjs`が行い、応答本文やkeyはログに出しません。
3. **vercel**(test成功かつgasが成功/スキップ): GitHub Environment`production`(Vercel用Secretを保持、承認者なし)で
   `vercel pull --environment=production` → `vercel build --prod` → `vercel deploy --prebuilt --prod`
   (Vercel CLIはバージョン固定)を実行します。

GAS変更とUI変更は同じpushに含めてかまいません(GASの確認後にUIが出ます)。
`main`へのpushがそのまま本番反映になるため、`git push`は必ずユーザーの明示承認後に行います(唯一の承認ゲート)。
docsだけの変更でもVercelへ再デプロイされます。

`?action=version`(doGet)は読み取り専用で`{ "build": "<commit SHA>" }`だけを返し、
プロキシ認証(`PROXY_SECRET`)の対象です。ローカルの`clasp push`では`dev`のままです。

#### ユーザーがGitHub/Vercel側で行う設定

| 種別 | 名前 | 内容 |
| --- | --- | --- |
| Secret | `CLASPRC_JSON` | clasp認証情報(既存) |
| Secret | `GAS_SCRIPT_ID` | Apps ScriptのスクリプトID(既存) |
| Secret | `GAS_DEPLOYMENT_ID` | 既存Webアプリのデプロイ ID(既存) |
| Secret | `GAS_API_URL` | GAS Web AppのURL(Vercelの同名変数と同じ値)。デプロイ判定・確認に使用 |
| Secret | `GAS_PROXY_SECRET` | **必須**。GASの`PROXY_SECRET`と同じ値(無いと`?action=version`が`Unauthorized`になり、デプロイ確認が失敗する) |
| Secret | `VERCEL_TOKEN` | Vercelのアクセストークン |
| Secret | `VERCEL_ORG_ID` | Vercelのチーム/ユーザーID(`.vercel/project.json`の`orgId`) |
| Secret | `VERCEL_PROJECT_ID` | VercelのプロジェクトID(`.vercel/project.json`の`projectId`) |
| Environment | `production` | Vercel用Secret(`VERCEL_*`)を保持。Required reviewers は設定しない(2026-11-08 自動化) |
| Vercel | Git連携 | **無効のまま**にする(有効だとpushで並行デプロイされ、GAS→UIの順序が崩れる) |

旧ワークフロー`deploy-gas.yml`は`deploy.yml`に統合して削除しました。

注意:

- 承認ゲートを戻したい場合は、Environment `production` に Required reviewers を設定するだけでよい
  (ワークフローの変更は不要。承認しない実行は放置せず「Reject」する)。

#### ロールバック

- GAS: `npx clasp deployments`/`npx clasp versions`で直前のバージョン番号を確認し、
  `npx clasp deploy -V <前のバージョン番号> -i <デプロイID>`で既存デプロイを戻します(URLは不変)。
  その後`?action=version`で戻ったビルドIDを確認します。次回のpushでは稼働中ビルドとの差分で再デプロイされます。
- Vercel: `npx vercel rollback`(直前の本番デプロイへ)または`npx vercel rollback <デプロイURL>`、
  もしくはダッシュボードで以前のデプロイを「Promote to Production」します。
- UIだけ戻す場合もGAS API契約の互換性(旧UIで動くこと)を確認します。各ラウンドで新GAS+旧UIの組合せを検証済みです。

手元からの緊急デプロイは`npm run gas:push`と`npm run gas:deploy`でも可能です
(要`npx clasp login`と`.clasp.json`。`GAS_BUILD`は`dev`のまま)。
