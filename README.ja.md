[English](README.md) | [한국어](README.ko.md) | **日本語**

![Werft：造船所で木の船を作るカワウソの船大工](assets/branding/banners/werft-readme-banner-1200x400.png)

# Werft

Werft は、会社が AI エージェントを作り、自社のインフラで動かすセルフホスト型プラットフォームです。

## できること

- Web コンソールでエージェントを作成してスキルと MCP サーバーを追加し、変更履歴を残します。
- ツールの権限を設定し、人の承認を必須にできます。
- Slack、Web コンソール、HTTP API、TypeScript SDK からセッションを開始して追えます。
- セッションごとに隔離された worker で Claude Agent SDK を実行し、一時停止・再開や checkpoint からの復元ができます。
- GitHub を接続してリポジトリで作業し、pull request を開きます。
- Docker Compose で 1 台のサーバーに、または Helm chart で Kubernetes にインストールします。

provider key とリポジトリ・object store の credential は worker に直接渡しません。ただし、実行中の attempt は制限された egress token で許可された経路を呼び出せます。

## クイックスタート

macOS か Linux に Docker Engine 28 以上、Docker Compose 2.24.6 以上、`git`、`curl`、`jq`、`uuidgen` が必要です。3000、5432、4566、3001 番ポートは空けておいてください。

```sh
git clone https://github.com/JeongJaeSoon/werft.git
cd werft
scripts/local.sh up --fake-model
```

初回はイメージをビルドするため、10 分ほどかかる場合があります。終わったら <http://127.0.0.1:3000> を開き、[デモアカウント](docs/quickstart.md#웹-콘솔-데모-계정)（韓国語のページ）でログインします。fake モデルは Anthropic の key が不要で、スクリプトどおりにだけ応答します。`scripts/local.sh down` はスタックと**すべてのデータ**を削除します。

実際の Claude を使う方法や API key の発行は、[ローカル試験サーバーの起動](https://jeongjaesoon.github.io/werft/ja/run-server/dev-server/)をご覧ください。

## ドキュメント

すべての文書は[ドキュメントサイト](https://jeongjaesoon.github.io/werft/ja/)にあります。

| やりたいこと | 文書 |
| --- | --- |
| サーバーをインストール・アップグレードする | [セルフホスティング](https://jeongjaesoon.github.io/werft/ja/run-server/self-hosting/)、[アップグレード](https://jeongjaesoon.github.io/werft/ja/run-server/self-hosting/upgrade-kubernetes/) |
| 公開イメージ・Helm chart・SDK を探す | [セルフホスティング](https://jeongjaesoon.github.io/werft/ja/run-server/self-hosting/)の公開パッケージ |
| SDK でセッションを操作する | [SDK クイックスタート](https://jeongjaesoon.github.io/werft/ja/getting-started/quickstart/)、[TypeScript SDK リファレンス](https://jeongjaesoon.github.io/werft/ja/sdk/) |
| HTTP API を呼び出す | [API ユースケースガイド](https://jeongjaesoon.github.io/werft/ja/reference/api-guide/) |
| 変更点と運用者の作業を確認する | [変更履歴](CHANGELOG.md)（韓国語） |

## コントリビューション

以下のリポジトリ文書は韓国語です。テストと CI がこれらのファイルを読みます。

| 文書 | 内容 |
| --- | --- |
| [Quickstart](docs/quickstart.md) | ローカルスタックを起動し、curl でセッションを一通り実行します |
| [モジュール一覧](docs/architecture/modules.md) | 各パッケージとドメインフォルダーが属するモジュールです |
| [テーブルの担当](docs/architecture/table-owners.md) | DB テーブルごとに書き込みを担当するフォルダーです |
| [CI check 一覧](docs/ci/checks.md) | 必須 check とその他の gate、再試行と不安定なテストの規則です |

## ライセンス

[PolyForm Small Business License 1.0.0](LICENSE) に基づく source-available のリポジトリです。次の 2 つのディレクトリだけは例外で、[Apache License 2.0](packages/sdk/LICENSE) です。

| パス | ライセンス |
| --- | --- |
| `packages/sdk`（npm `@werft-ai/sdk`） | Apache-2.0 です。npm の配布物には `packages/client` のコードと `packages/contracts` の型が同梱され、配布物全体が Apache-2.0 です（[NOTICE](packages/sdk/NOTICE)） |
| `examples/` | Apache-2.0 です（[examples/LICENSE](examples/LICENSE)） |
| その他すべて（サーバー、Web コンソール、`packages/client`・`packages/contracts`・`packages/ui` を含む残りのパッケージ） | PolyForm Small Business 1.0.0 です |

`LICENSE` の "Small Business" 条項の要約は次のとおりです。効力は英語の原文が優先します。

- 会社の利益のための利用は、その会社の従業員と独立請負業者が合計 100 人未満で、直前の課税年度の総収益が 100 万米ドル（2019 年基準、米国労働統計局の CPI で物価調整）未満なら、許可された目的です。会社には、その会社を支配する組織、その会社が支配する組織、同じ支配を受ける組織が含まれます。
- それ以外の利用は、許可された目的かを `LICENSE` の原文で確認し、該当しなければ別のライセンスをお問い合わせください。
- コピーを他の人に渡すときは、ライセンス全文（または URL）と `LICENSE` 冒頭の `Required Notice:` の行も渡してください。

As an additional permission, freee K.K. and organizations it controls may use, copy and modify the software for their own internal business operations regardless of size or revenue; see [LICENSE-FREEE.md](LICENSE-FREEE.md).

評価・商用ライセンスのお問い合わせ：jaesoon@94soon.dev
