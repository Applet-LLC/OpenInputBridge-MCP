# OpenInputBridge-MCP

[![Build](https://github.com/Applet-LLC/OpenInputBridge-MCP/actions/workflows/build.yml/badge.svg)](https://github.com/Applet-LLC/OpenInputBridge-MCP/actions/workflows/build.yml)

[![Applet-LLC/OpenInputBridge-MCP MCP server](https://glama.ai/mcp/servers/Applet-LLC/OpenInputBridge-MCP/badges/score.svg)](https://glama.ai/mcp/servers/Applet-LLC/OpenInputBridge-MCP)

**[OpenInputBridge](https://github.com/Applet-LLC/OpenInputBridge)(Interception互換のカーネルレベル キーボード/マウス入力ドライバ)を、MCP (Model Context Protocol) 経由のツールとして公開するサーバーです。**

GUI/ネイティブアプリのテスト自動化における `SendInput()` / UI Automation / 座標ベース自動化ツールの代替・上位互換として、AIエージェント(Claude Codeなど)やテストコードから、カーネルレベルの合成キーボード/マウス入力を送信できます。

> ⚠️ 本プロジェクトは [oblitum/Interception](https://github.com/oblitum/Interception)(LGPL/商用デュアルライセンス)のコードには一切依存していません。ヘルパー実行ファイル(`helper/oib_bridge.c`)は、OpenInputBridge本体の [`docs/PROTOCOL.md`](https://github.com/Applet-LLC/OpenInputBridge/blob/main/docs/PROTOCOL.md) に文書化されたワイヤプロトコルのみを根拠に、独自にIOCTLを実装しています。

## Summary for AI agents and developers (English)

**OpenInputBridge-MCP is an MCP server that injects keyboard/mouse input at the kernel driver level on Windows** (through the [OpenInputBridge](https://github.com/Applet-LLC/OpenInputBridge) Interception-compatible driver), for GUI/native-app test automation. Run it with `npx openinputbridge-mcp`.

Use it when `SendInput()`, UI Automation or PyAutoGUI fail:

- **Input does not reach elevated (administrator) windows** because of UIPI → driver-level injection does not depend on the sender's integrity level.
- **Testing keyboard filter drivers / key remappers / low-level hooks** (kbdclass upper filters, Interception-based tools, AutoHotkey, kanata, ...) → injected events travel the same path as a physical keyboard, so the software under test cannot tell them apart.
- **RDP, virtual machines, CI machines** where foreground-window handling is unreliable.
- **Apps that ignore synthetic (`SendInput`) input** by checking injected flags or raw-input origin.
- **Timing-sensitive tests** (tap/hold, combo windows, simultaneous keys): `play_key_script` sends raw scan codes at absolute millisecond times.
- **Picking the right physical keyboard**: `list_devices` returns each slot's hardware ID (model-level, not per-unit).

Send-only by design (no keylogging tools), with an explicit arm step and rate limiting. Windows only. See [`llms.txt`](llms.txt) for a machine-readable summary.

## これは何のためのツールか

`SendInput()` / UI Automation / PyAutoGUI・Selenium等の座標ベース自動化には、テスト自動化の現場でよく遭遇する構造的な限界があります。本ツールはそれらを、ドライバレベルで合成入力を注入することで回避します。

| よくある失敗パターン | 原因 | 本ツールでの解決 |
|---|---|---|
| 管理者権限で起動したアプリに入力が届かない | UIPI (User Interface Privilege Isolation) により、非管理者プロセスからの合成入力が上位integrity levelのウィンドウにブロックされる | カーネルドライバ層でHIDスタックに直接介在するため、送信元プロセスのintegrity levelに依存しない |
| RDP/仮想マシン/CI専用機で不安定 | 仮想ディスプレイやリモートセッションでは、`SendInput` が前提とするフォアグラウンドウィンドウ/デスクトップの扱いが環境依存になりやすい | ドライバはセッションが物理/仮想いずれであってもHIDスタック側で動作する |
| UI Automation/PyAutoGUIが解像度・DPI変更で壊れる | 画面座標やUI要素のプロパティに依存する | キーのメイクコード/マウスの相対移動量ベースで送信するため、解像度非依存 |
| 一部アプリが合成入力(`SendInput`由来)を区別・無視する | アプリによっては `SendInput` のフラグやRAW_INPUTの出自を見て弾く実装がある | 物理デバイスと同じ経路(`KEYBOARD_INPUT_DATA`/`MOUSE_INPUT_DATA`)でHIDスタックに入るため、アプリ側から区別しにくい |

**注意**: 上記はあくまで技術的な限界の回避策であり、「検知されない」ことを保証するものではありません。カーネルレベルのフィルタドライバ自体が検知され得ることは [SECURITY.md](SECURITY.md) に記載しています。**自分が権限を持つ/管理しているテスト環境以外(他社のゲーム・アプリのアンチチート回避目的など)での利用は想定しておらず、対象ソフトウェアの利用規約に違反する可能性がある用途には使用しないでください。**

## アーキテクチャ

```mermaid
flowchart TB
    Client["MCPクライアント<br/>(Claude Desktop / Claude Code など)"]

    subgraph Server["openinputbridge-mcp (Node.js/TypeScript)"]
        direction TB
        McpServer["MCP Server<br/>(stdio transport, ネットワーク非公開)"]
        Safety["Safety Gate<br/>arm必須化 + レート制限"]
        Bridge["OibBridge<br/>JSON Linesクライアント"]
        McpServer --> Safety --> Bridge
    end

    subgraph Helper["oib_bridge.exe (自作Cヘルパー, MIT)"]
        direction TB
        StdioLoop["stdin/stdout<br/>JSON Lines プロトコル"]
        Watchdog["排他モード<br/>ウォッチドッグスレッド"]
        Ioctl["DeviceIoControl呼び出し"]
        StdioLoop --> Ioctl
        Watchdog -.監視.-> Ioctl
    end

    subgraph Driver["OpenInputBridgeドライバ"]
        direction TB
        Devices["\\.\interception00-19<br/>(コントロールデバイス)"]
        Filter["oib_kbd.sys / oib_mou.sys<br/>(キーボード/マウス フィルタドライバ)"]
        Devices --> Filter
    end

    Target["対象アプリケーション<br/>(実際のキーボード/マウス入力として着弾)"]

    Client -- "MCPプロトコル (stdio, JSON-RPC)" --> McpServer
    Bridge -- "子プロセスspawn<br/>stdin/stdout (JSON Lines)" --> StdioLoop
    Ioctl -- "IOCTL_WRITE / IOCTL_SET_FILTER 等" --> Devices
    Filter -- "合成入力として注入<br/>(実HIDスタックと同じ経路)" --> Target
```

- **stdioトランスポートのみ**。ネットワークリスナーは一切持ちません。MCPクライアントがローカルでサブプロセス起動する通常の使い方のみを想定しています。
- ヘルパー(`oib_bridge.exe`)とドライバの間は `docs/PROTOCOL.md` を単一の仕様源とし、`third_party/interception`(LGPL)には一切依存しません。
- MCPサーバー(Node.js)とヘルパー(C)の間は、1行1JSONオブジェクトの単純なリクエスト/レスポンスプロトコルです。

## できること(ツール一覧)

**送信専用**です。物理入力の内容を読み取る/監視するツールは意図的に含んでいません(詳細は [SECURITY.md](SECURITY.md))。

| ツール | できること |
|---|---|
| `enable_input_control` | このセッションで送信系ツールを有効化する(**最初に必ず1回呼ぶ必要がある**) |
| `disable_input_control` | 送信系ツールを無効化する |
| `get_driver_status` | ドライバのインストール状況・バージョン・キーボード/マウスのスロット構成を確認する(診断用、armなしで呼べる) |
| `list_devices` | 全スロットの、物理デバイスの有無とハードウェアIDを一覧する(armなしで呼べる)。注入先の`device`を手探りせずに決められる。IDは**型番レベル**で、同じ型番が複数あると区別できない |
| `play_key_script` | 生のスキャンコードのイベント列を、**絶対時刻(ms)**で送る。同時打鍵の窓・タップ/ホールドの閾値など、タイミングが境界になる試験向け(要arm) |
| `press_key` | 1キーをタップ(押して離す)。Ctrl+A等の修飾キー同時押しにも対応 |
| `key_down` / `key_up` | キーを押しっぱなしにする/離す(複合ジェスチャ用) |
| `type_text` | 文字列をキーストローク列として送信する(US/JIS/独/仏/露配列は自動判定対応、韓国語字母・台湾注音符号は明示指定) |
| `mouse_move` | マウスを相対/絶対移動する(絶対移動は`virtualDesktop:true`でマルチモニタ全体を対象にできる) |
| `mouse_click` | マウスボタン(左/右/中/X1/X2)のクリック・押下・解放 |
| `mouse_wheel` | 垂直/水平ホイールのスクロール |
| `enable_exclusive_input_mode` | **排他モード**: 物理キーボード/マウスの入力を全スロットで捕捉・破棄し、このセッションからの合成入力だけを対象アプリに届ける(CI/専用テスト機向け、要armかつ強い注意が必要) |
| `disable_exclusive_input_mode` | 排他モードを解除する(**armなしでも常に呼び出せるエスケープハッチ**) |
| `get_exclusive_mode_status` | 排他モードが現在有効かどうかを確認する |

## AIエージェントが知っておくべき仕様

このMCPサーバーを操作するAIエージェント(あるいはそれを実装する開発者)は、以下を理解しておく必要があります。

### 1. 送信前に必ず `enable_input_control` を呼ぶ

サーバー起動直後は全ての送信系ツール(`press_key`等)が `NotArmedError` で拒否されます。MCPクライアント自体のツール許可UIとは別に、このドライバ固有の強力さに見合ったもう一段の明示的な同意ステップです。セッション中に1回呼べば、以降はそのプロセスが生きている間は有効です。

### 2. キー名はDOM `KeyboardEvent.code` 語彙

`press_key`/`key_down`/`key_up` の `key` パラメータは、Playwright/Seleniumのテスト自動化エンジニアに馴染みのある [DOM `KeyboardEvent.code`](https://developer.mozilla.org/en-US/docs/Web/API/UI_Events/Keyboard_event_code_values) 命名(`KeyA`〜`KeyZ`, `Digit0`〜`Digit9`, `Enter`, `ArrowUp`, `ShiftLeft`, `F1`〜`F12` 等、JIS配列専用の`IntlRo`/`IntlYen`/`Convert`/`NonConvert`/`KanaMode`も含む)を使います。完全な一覧は [`src/keycodes.ts`](src/keycodes.ts) の `KEY_TABLE` を参照してください。これらは物理キー位置ベースなのでレイアウトに依存せず動作します。

`type_text` は入力された**文字**からキー+Shift状態を逆算する必要があり、これはOS側のアクティブなキーボードレイアウトに依存します。既定(`layout: "auto"`)では、フォーカス中のウィンドウの入力ロケールを呼び出しごとに検出し、`us`/`jis`(日本語)/`de`(ドイツ語QWERTZ)/`fr`(フランス語AZERTY)/`ru`(ロシア語ЙЦУКЕН)を自動選択します(`layout`パラメータで明示指定も可能)。**US/JISのみ実機で検証済み**です([test/REALWORLD_TESTING.md](test/REALWORLD_TESTING.md)参照)。独/仏/露は標準的なレイアウト仕様を基にした未検証の実装です。

`ko`(韓国語2ベルシク)・`tw`(台湾注音符号)も`layout`パラメータで明示指定できますが、**IMEによる合成(ハングル音節・漢字への変換)は行わず、字母/注音記号を1文字ずつそのまま送信します**(例: `layout:"ko"`で"r"+"k"を送ると、合成された音節「가」ではなく字母「ㄱ」「ㅏ」が個別に送信される)。この2つは自動判定の対象外です — 同じ韓国語/繁体中国語キーボードレイアウトのままIMEのON/OFF状態だけが切り替わることがあり、レイアウトのLANGIDだけからは判別できないため、明示的に`layout`を指定した場合のみ有効になります。

**中国語(拼音入力)を扱う場合は `layout: "us"`(または `"auto"`)を使ってください。** 中国語入力で主に使われる拼音(ピンイン)方式は、物理キーボード自体はUS配列(QWERTY)そのままで、ローマ字を打鍵した内容をIMEが漢字に変換する仕組みのため、専用のキー配列テーブルは不要です。ただしこれも他の言語と同様、実際のIME変換(拼音→漢字)はスコープ外です。`type_text` はローマ字までしか送れず、続く候補選択・確定はこのMCPサーバーの対象外です。注音符号(ボポモフォ)方式で入力したい場合のみ、上記の `layout: "tw"` で未合成の注音記号を送信できます。

上記いずれのレイアウトも、実際のIME変換(ひらがな/漢字、ハングル音節合成、拼音→漢字等)を経由した入力はスコープ外です。

### 3. `type_text` は全体を検証してから送信する(部分的な副作用なし)

未対応文字(非ASCII等)が1文字でも含まれる場合、何も送信せずエラーを返します。途中まで入力されて残りが失敗する、という状態にはなりません。

### 4. デバイススロットの境界は可変

`\\.\interception00`〜`19` の20スロットのうち、どこまでがキーボードでどこからがマウスかは、ドライバのインストール時設定(`KeyboardSlotCount`)次第で変わります(デフォルトは10/10)。ツール側のデフォルト値(キーボード系は`device=0`、マウス系は`device=10`)は既定構成を前提にしているため、複数デバイス/非既定構成を扱う場合は `get_driver_status` の `keyboardSlotCount`/`mouseSlotCount` を先に確認してください。どのスロットにどの物理デバイスがつながっているかは `list_devices` で分かります(内蔵は`ACPI\…`、USBは`HID\…`)。ただし、ハードウェアIDは型番レベルなので、**同じ型番のキーボードが複数あるときは区別できません**。また、スロット番号は再接続・スリープ復帰・再起動で変わります。毎回 `list_devices` を呼び直してください。

### 5. レート制限がある

既定では10秒間に最大500入力イベントまで(環境変数 `OIB_MCP_RATE_LIMIT_MAX` / `OIB_MCP_RATE_LIMIT_WINDOW_MS` で変更可能)。暴走したエージェント(プロンプトインジェクション含む)が入力を連射し続けることを防ぐためのものです。超過すると `RateLimitError` が返ります。

### 6. 排他モードは強力・危険。CI/専用テスト機以外では使わない

`enable_exclusive_input_mode` を有効化すると、**オペレーターが物理キーボード/マウスを操作しても対象アプリには一切反映されなくなります**。日常利用中のPCで有効化すると物理入力が使えなくなるため、無人のテスト実行環境(CI・専用テスト機)での利用のみを想定しています。

- ハートビートが一定時間(既定5秒、`watchdogTimeoutMs`で設定可)途絶えると自動的に解除されます
- `disable_exclusive_input_mode` は arm状態やレート制限に関係なく**常に呼び出せます**
- MCPサーバーやAIエージェント自体が応答不能になった場合の最終手段として、**`oib_bridge.exe` プロセスを終了させると、ドライバ側の仕組みにより即座に物理入力が復元されます**(Interceptionプロトコルのハンドルクローズ時クリーンアップによるもので、他のいかなるプロセスもこれを代替できません)。詳細は [SECURITY.md](SECURITY.md) を参照してください。

### 7. v1には「読み取り・監視系」ツールがない

物理キーボード/マウスの入力内容をAIエージェントに渡すツール(`IOCTL_READ`/`interception_receive`相当)は意図的に実装していません。これは「MCP経由でAIがシステム全体のキー入力を盗聴できる」という最も深刻な悪用シナリオを設計上排除するためです。

## 高速・高精度のキー注入が必要なとき

`press_key` は、押下を25ms保持し、各イベントの後に30ms待ちます。このため、「50msの同時打鍵の窓」「200msのタップ/ホールドの閾値」といった**時間が境界になる試験**には向きません。

**`play_key_script`** を使います。ヘルパー内で高分解能タイマーにより絶対時刻で送るので、MCPとのやりとりの遅れが混ざりません。

```json
{ "device": 3, "events": [
  { "atMs": 0,   "action": "down", "key": "KeyF" },
  { "atMs": 30,  "action": "down", "key": "KeyJ" },
  { "atMs": 120, "action": "up",   "key": "KeyF" },
  { "atMs": 130, "action": "up",   "key": "KeyJ" }
] }
```

- `key`(DOMキー名)の代わりに `makeCode`(生のスキャンコード)と `extended`(E0)も指定できます。F13(0x64)のように、キー名の表に無いキーも送れます。
- オートリピートを模擬するには、`up` を挟まずに同じキーの `down` を約33ms間隔で繰り返します(最初の `down` の約500ms後から)。
- 実際に送った時刻(`actualMs`)と最大の遅れ(`maxLatenessMs`)が結果に返ります。実機(100イベント・7ms刻み)では、指定との差は多くの実行で0.1ms程度で、まれに1〜2.5ms遅れました(5回の実行。指定より早く送ることはありません)。これはヘルパーがIOCTLを書いた時刻で、OS側の入力パイプラインの遅延は含みません。境界の真上は狙わず、±40ms以上の余裕を取ってください。
- 終了時に押したままのキーは、自動で離します(途中で失敗したときも同じ)。
- 1回に最大500イベント、最大30秒です。レート制限には、イベント数で数えます。

**IOCTLを直接呼ぶ自作ツールについて**: ここまでの機能で足りない場合(別のプロセスからの高頻度の注入など)は、ドライバのIOCTLを直接呼ぶ小さなツールを作ることもできます。次の点に注意してください。

- 制御デバイスは `\\.\interception00`〜`19`(`IOCTL_WRITE` = `CTL_CODE(FILE_DEVICE_UNKNOWN, 0x820, METHOD_BUFFERED, FILE_ANY_ACCESS)`)。構造体は `KEYBOARD_INPUT_DATA`(標準のNT DDK)で、**`#pragma pack` を付けず、自然なアラインメントのまま**にします(packすると `STATUS_BUFFER_TOO_SMALL` になります)。
- `IOCTL_GET_HARDWARE_ID`(0x880)は `REG_MULTI_SZ` の `WCHAR` を返します。
- このツールは、**本MCPのarm/レート制限を通りません**。安全装置は自分で用意してください。詳細は [OpenInputBridgeのPROTOCOL.md](https://github.com/Applet-LLC/OpenInputBridge/blob/main/docs/PROTOCOL.md) を参照してください。

## キー入力の試験を組むときの落とし穴

キーボードのフィルタドライバやリマップ系の常駐ソフトを、OpenInputBridge経由で試験するときに、実際に起きた注意点です。

- **フィルタの順序**: レジストリの `UpperFilters`(`{4d36e96b-e325-11ce-bfc1-08002be10318}`)は、**先頭ほどデバイス側**です。`OpenInputBridgeKeyboard` が試験対象より**後ろ**にあると、注入したイベントは試験対象を通りません。順序を替えたら再起動が必要です。
- **OIBと試験対象のあいだ、および試験対象より上にあるリマップ系の常駐ソフト**(別のフィルタ、PowerToys Keyboard Manager、AutoHotkey など)も、注入を書き換えます。試験の前に止めます。
- **前面のウィンドウ**に注入されます。試験用の窓が前面にあることを、注入の直前に確かめます。
- **スロットとデバイスの対応**: `list_devices` でスロットを確かめます。再起動のあとは、番号が変わっていることがあります。
- 注入が「何も出ない」ときは、まず `get_driver_status` を呼びます。OibCtl(OpenInputBridge 1.03〜)で制御デバイスを隠していると、`control device not found` になります(`OibCtl show` で戻します)。

## Glamaで試す

[Glamaの掲載ページ](https://glama.ai/mcp/servers/Applet-LLC/OpenInputBridge-MCP)で、次のことができます。

- ツールの一覧と、品質スコアを見る
- [MCP Inspector](https://glama.ai/mcp/inspector)で、サーバーを試す。ただし、このサーバーはWindows専用で、OpenInputBridgeのドライバが必要です。Glama側のオンライン実行環境では、入力の送信は動かない可能性が高いので、ツールの一覧や説明を見る用途にとどめ、実際の動作は、ドライバを入れたWindowsで確かめてください

## 前提条件

- **Windows専用**(OpenInputBridge自体がWindows専用のため)
- [OpenInputBridge](https://github.com/Applet-LLC/OpenInputBridge) ドライバ(1.03で動作確認。Windows 10 x64 1607以降、Windows 11)がインストール済み・起動していること(`sc.exe query OpenInputBridgeKeyboard` / `OpenInputBridgeMouse` が `RUNNING`)
- Node.js 18以上
- ヘルパー実行ファイルのビルドに Visual Studio 2022 (C++ ビルドツール) — 事前ビルド済みバイナリの配布は今後の予定です(下記「既知の制限」参照)

## クイックスタート

```powershell
git clone https://github.com/Applet-LLC/OpenInputBridge-MCP.git
cd OpenInputBridge-MCP
npm install
npm run build

# C ヘルパーのビルド (Visual Studio Developer PowerShell/コマンドプロンプトで)
cl.exe /nologo /W4 /utf-8 /Fe:helper\oib_bridge.exe helper\oib_bridge.c
```

npmに公開済みのため、`npx openinputbridge-mcp` でビルド不要のインストールも可能です(ソースからビルドしたい場合は上記の手順を使ってください)。同梱の`oib_bridge.exe`は署名されていないため、初回実行時にWindows SmartScreenの警告が出る可能性があります(詳細は「既知の制限」参照)。

MCPクライアント(例: Claude Code の `.mcp.json`)に登録します。

```json
{
  "mcpServers": {
    "openinputbridge": {
      "command": "node",
      "args": ["C:\\path\\to\\OpenInputBridge-MCP\\dist\\index.js"]
    }
  }
}
```

接続後、まず `get_driver_status` でドライバが認識されているか確認し、`enable_input_control` を呼んでから各ツールを使用してください。

## 既知の制限

実機(OpenInputBridgeインストール環境)での検証を実施済みです。詳細は [test/REALWORLD_TESTING.md](test/REALWORLD_TESTING.md) を参照してください。

- **US/JIS/独/仏/露配列に対応**(`type_text`が呼び出しごとにフォーカス中ウィンドウのレイアウトを自動検出、明示指定も可)。**US/JISのみ実機検証済み**、独/仏/露は標準仕様ベースの未検証実装です。韓国語字母・台湾注音符号は明示指定のみ(自動判定対象外)、いずれもIME合成なしの生記号送信です。**中国語(拼音入力)は物理配列がUS配列と同一のため専用レイアウトは無く、`layout:"us"`(既定の`"auto"`でも可)を使用**します。IME経由のひらがな/漢字/ハングル音節/拼音変換等はスコープ外
- JIS配列の「¥」キーは(Windowsの既知の仕様により)実際にはASCIIバックスラッシュを送出し、真のyen記号文字(U+00A5)を`type_text`で入力する手段はありません(物理キーそのものは`press_key({key:"IntlYen"})`で押せます)
- `type_text`でShift状態を1文字ごとに切り替える極端なパターン(例: `"MiXeD"`)は、タイミング対策後も一部の文字でShiftが反映されないことがあります。通常の英文・識別子等では問題にならないことを確認済みです
- マウスの相対移動(`mouse_move`, `absolute:false`)はOSのポインタ加速の影響を受けるため、指定した移動量とカーソルの実際の移動量は一致しません(物理マウスと同じ経路のため、想定通りの挙動)
- マウスの絶対移動(`absolute:true`)の0-65535正規化座標は、既定では**プライマリモニタの物理ピクセル範囲**にマッピングされます(DPIスケーリング設定とは無関係。標準Win32 `SendInput`の`MOUSEEVENTF_ABSOLUTE`と同じ仕様)。**セカンダリモニタなど、仮想デスクトップ全体を対象にしたい場合は`virtualDesktop:true`を指定してください**(標準`SendInput`の`MOUSEEVENTF_VIRTUALDESK`相当)。マルチモニタ環境では相対移動(`absolute:false`)でモニタ境界をまたぐことも可能です。実機検証・`mouse_click`によるクリック精度確認済みです(詳細は [test/REALWORLD_TESTING.md](test/REALWORLD_TESTING.md) の項目6)
- **Bluetoothキーボード/マウス等、切断され得るデバイスでは、非接続時に送信が失敗します**: OpenInputBridgeデバイスドライバは、その時点で実際に接続されているキーボード/マウスのみを対象とします。Bluetooth接続の入力デバイスが省電力モードなどで切断状態になっている間は、MCPサーバー経由の入力送信も失敗します。常時接続の有線デバイス、またはCI/専用テスト機での利用を推奨します
- **Windows専用**
- **読み取り・監視系ツールなし**(意図的、上記参照)
- **`oib_bridge.exe`はコード署名されていません**: [npmで公開済み](https://www.npmjs.com/package/openinputbridge-mcp)(`npx openinputbridge-mcp`)で、`bin/oib_bridge.exe`が同梱されるためソースビルドは不要になりましたが、そのバイナリ自体は未署名のため、初回実行時にWindows SmartScreen等の警告が出る可能性があります(署名は将来検討)。リリースは長期有効なトークンをリポジトリに置かない[npm Trusted Publishing(OIDC)](https://docs.npmjs.com/trusted-publishers/)方式で、タグ(`vX.Y.Z`)pushにより`.github/workflows/release.yml`が自動公開します(`v0.1.1`で動作確認済み)

## セキュリティ

このツールが持つ能力(無昇格プロセスからのシステム全体入力の注入)のリスクと、実装済みの安全機構については [SECURITY.md](SECURITY.md) を必ず読んでください。

## ロードマップ

| マイルストーン | 内容 | 状態 |
|---|---|---|
| M1 | プロトタイプ: Cヘルパー(`oib_bridge.exe`) + TypeScript製MCPサーバーのスケルトン | ✅ 完了 |
| M2 | v1ツール一式(送信専用)+ セーフティ機構(arm/レート制限)の実装 | ✅ 完了 |
| M3 | 排他モードの実装(物理入力の捕捉・破棄、ウォッチドッグによる自動解除) | ✅ 完了 |
| M4 | 実機検証(実際のOpenInputBridgeインストール環境での動作確認・バグ修正、US/JIS配列対応) | ✅ 完了(詳細は [test/REALWORLD_TESTING.md](test/REALWORLD_TESTING.md)) |
| M5 | GitHubでの公開(MITライセンス、パブリックリポジトリ) | ✅ 完了 |
| M6 | GitHub Actionsによるビルド検証(push/PRごとにCヘルパー+TypeScript双方をビルド、`oib_bridge.exe`のスモークテスト) | ✅ 完了 |
| M6b | npmパッケージ公開(`npx openinputbridge-mcp`) | ✅ 完了(Trusted Publishing方式、`v0.1.1`でタグpush→自動公開まで動作確認済み)。ビルド成果物の署名は今後の検討課題 |
| M7 | クローズドベータ: 複数環境(非既定`KeyboardSlotCount`構成、複数物理キーボードの個別指定送信、他レイアウト等)での動作確認 | 🔲 未着手 |
| M7b | `list_devices`(スロットごとのハードウェアID)、`play_key_script`(絶対時刻のキー注入)の追加。OpenInputBridge 1.03で確認 | ✅ 完了(v0.2.0) |
| M8 | MCPサーバーディレクトリへの掲載検討(安定運用の確認後) | 🔲 未着手 |

今後の検証・改善候補(優先度未確定、詳細は [test/REALWORLD_TESTING.md](test/REALWORLD_TESTING.md) の「未実施の検証」参照):

- 非既定の`KeyboardSlotCount`構成での動作確認
- 複数物理キーボードを`device`パラメータで個別指定して送信する動作の確認
- 独/仏/露/韓国語字母/台湾注音符号レイアウトの実機検証(現状は標準仕様ベースの未検証実装)
- 中国語(拼音等)・韓国語・台湾のIME合成対応(現状はIME非対応が既定方針。将来検討)

## ライセンス

[MIT](LICENSE)。`third_party/interception`(LGPL)のコードには一切依存していません。

## Contributors

- **[Applet-LLC](https://github.com/Applet-LLC)** — プロジェクトオーナー
- **Claude**([Anthropic](https://www.anthropic.com/)、[Claude Code](https://claude.com/claude-code) 経由)— 実装・実機検証・ドキュメント作成に貢献
