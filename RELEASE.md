# リリース手順

利用者がAPIキーや設定を入れ直さずに更新できるよう、次の手順を守ってください。

## 事前に知っておくこと

- **Android版は、これまでと同じPCでビルドしてください。** 署名に使うデバッグ鍵 (`%USERPROFILE%\.android\debug.keystore`) が変わると、既存のアプリに上書きインストールできず、利用者はアンインストールが必要になります（その時点でAPIキーなどが消えます）。
- **Android版のアプリID (`com.michicom.ankillm`) は変えないでください。** 変えると別アプリとして入り、データが引き継がれません。表示名は SuguAnki のままで問題ありません。
- `apps/mobile/android/app/build.gradle` の `versionCode` は、リリースのたびに必ず増やしてください（1.0.4 は `4`）。
- 次のバージョンを出すときは、各 `package.json` の `version`、ルート `package.json` のビルドスクリプト内のファイル名、`build.gradle` の `versionCode` / `versionName`、`packages/frontend/public/app.js` の `CURRENT_APP_VERSION` をそろえて更新してください。

## 設定が引き継がれる仕組み

| 対象 | 引き継ぎ方法 |
|---|---|
| Windows版のAPIキー | 初回起動時に `%APPDATA%\AnkiLLM\.env` を `%APPDATA%\SuguAnki\.env` へコピー |
| Windows版のアプリ内設定（デッキ・モデル・カスタムフィールド・履歴など） | 初回起動時に `%APPDATA%\AnkiLLM\Local Storage` を `%APPDATA%\SuguAnki\Local Storage` へコピー |
| Android版のAPIキーと設定 | 同じアプリIDと署名で上書き更新するので、データはそのまま残る |
| 両方共通 | 旧名 `anki_llm_*` で保存された設定を、起動時に `suguanki_*` へ移す |
| 廃止されたモデル | 保存されていた旧モデルは、後継モデルへ自動で切り替わる |

コピーが終わってから、Windows版は旧 AnkiLLM を自動でアンインストールします。

## ビルド

```bash
npm install
```

```bash
npm run build:windows
```

```bash
npm run build:android
```

`Builds/` に次のファイルができます。

- `SuguAnki-Setup-1.0.4.exe`
- `SuguAnki-1.0.4-win.zip`
- `latest.yml`
- `SuguAnki-Android-v1.0.4.apk`

## GitHub Release の作成

1. `MICHICOM/AnkiLLM` で新しいリリースを作ります。タグは `1.0.4`（これまでと同じく `v` なし）。
2. 上の4ファイルをアップロードします。**ファイル名は変えないでください。** `latest.yml` に書かれた exe 名と一致しないと、Windows版の自動更新が失敗します。
3. `.apk` は1つだけにしてください（Android版の更新確認は最初に見つかった `.apk` を使います）。
4. 「Set as the latest release」を有効にして公開します。

公開すると、インストール済みの AnkiLLM 1.0.2 で次のように更新されます。

- **Windows:** 起動時に更新を見つけてダウンロードし、再起動するとインストールされます。SuguAnki として起動し、APIキーと設定を引き継ぎます。
- **Android:** 起動時に更新の確認が出て、「OK」を押すとAPKのインストール画面が開きます。上書き更新になり、APIキーと設定はそのまま残ります。

## 公開後の確認

- Windows: 更新後に SuguAnki を起動し、ヘッダーが「Gemini: 設定済」になっていること。
- Android: 更新後に「Gemini: 設定済」になっていて、カードを生成・登録できること。
- 開発中に `com.michi.suguanki`（未公開の1.0.3テスト版）を入れた端末では、そちらは別アプリなので手動でアンインストールしてください。
