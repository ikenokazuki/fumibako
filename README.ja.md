# Fumibako（文箱）

**社外の人に、パスワードなしで機密ファイルを届ける。サーバーは中身を読めません。**

Fumibako は、自分のサーバーで動かす、エンドツーエンド暗号化のファイル送信サービスです。ファイルは送る人のブラウザで暗号化し、受け取る人のブラウザで復号します。本人の確認にはパスキーを使うので、ZIP のパスワードを別のメールで送る必要も、相手にアカウントを作ってもらう必要もありません。

[English](README.md) · [仕組み](docs/HOW_IT_WORKS.ja.md) · [守れるもの・守れないもの](docs/THREAT_MODEL.ja.md) · [暗号の形式](docs/FORMAT.ja.md) · [運用（英語）](docs/OPERATIONS.md)

<p><img src="docs/images/send.png" width="49%" alt="ファイルを置いて送る画面"> <img src="docs/images/receive.png" width="49%" alt="届いたファイルを開いた画面"></p>

## できること

- **相手を指定して届ける。** 初めての相手は、あなたがメールで送ったリンクを開き、確認コードを入れてパスキーを作ります。次からはパスキーだけで受け取れます。
- **リンクで渡す。** 受け取る人にパスキーは要りません。リンクを持っている人なら誰でも開けるので、合言葉、開ける回数、期限を付けられます。
- **鍵はパスキーから作る。** WebAuthn の PRF 拡張を使います。秘密の鍵は、暗号化した形でもサーバーに置きません。
- **耐量子暗号。** 鍵は X-Wing（ML-KEM-768 + X25519）で包み、ファイルは XChaCha20-Poly1305、合言葉は Argon2id で守ります。
- **改ざんの検知。** 書き換え、並べ替え、切り詰め、入れ替えがあったファイルは開けません。壊れたファイルを保存することもありません。
- **鍵のすり替えの検知。** 相手の鍵は、あなたのリンクの中にだけあった秘密で証明されます。サーバーが別の鍵に替えると、送る人の画面に警告が出ます。
- **会社で使うための機能。** メンバーと管理者、シングルサインオン（OpenID Connect）、送った記録、取り消し。監査用の鍵も選べます（使っていることは、送る人にも受け取る人にも表示されます）。
- **自社の中継サーバーからメールを送る。** DKIM で署名します。サーバーが送るメールには、鍵もファイル名も入りません。
- **ホスティング。** 1 台で複数の組織を扱えます。組織ごとの上限、請求に使える使用量、招待制の申し込み、通報の受付があります。
- **小さい。** プロセスは 1 つ、データベースは SQLite、保管先はディスクか S3 互換です。サーバーは事前に機械語へコンパイルしてあり、コンテナにはシェルもパッケージ管理も JavaScript のソースも入っていません。

## 試す

Docker か Podman が要ります。

```bash
mkdir -m 700 secrets
head -c 32 /dev/urandom > secrets/master-key && chmod 444 secrets/master-key
docker run -d --name fumibako -p 127.0.0.1:3000:3000 \
  --read-only --cap-drop=ALL --security-opt no-new-privileges \
  -e ORIGIN=http://localhost:3000 \
  -v "$PWD/secrets/master-key:/run/secrets/master-key:ro" \
  -v fumibako-data:/data \
  ghcr.io/ikenokazuki/fumibako:0.3.0
docker logs fumibako
```

ログに出る準備用のリンクを開きます。パスキーが使えるのは `http://localhost` と `https://` のアドレスだけです。

HTTPS の本番のサーバーには [deploy/compose.yaml](deploy/compose.yaml) を使います。

```bash
cd deploy
mkdir -m 700 secrets
head -c 32 /dev/urandom > secrets/master-key && chmod 444 secrets/master-key
echo DOMAIN=files.example.com > .env
docker compose up -d
docker compose logs fumibako
```

メール、シングルサインオン、S3、バックアップ、他の組織への提供は [Operations](docs/OPERATIONS.md) にあります。

## コンテナを使わない

同じサーバーを npm のパッケージでも配っています。Node.js 22.13 以上か Bun 1.5 以上があれば動き、ほかのパッケージは入りません。

```bash
npx fumibako serve
```

`http://localhost:3000` で始まり、データは `./fumibako-data` に置きます。Amazon EC2 のような仮想サーバーでは、HTTPS のプロキシの後ろでサービスとして動かし、ファイルはディスクか S3 に置きます。手順は [Operations](docs/OPERATIONS.md#without-containers) にあります。自分の Node.js のサーバーに組み込むときは、パッケージの `createFumibako()` を使います。

記録は SQLite に置くので、**消えないディスクと、動き続ける 1 つのプロセス**が要ります。それがない Cloud Functions・Cloud Run・AWS Lambda などには、まだ対応していません。

## コマンドから使う

```bash
npm install -g fumibako
export FUMIBAKO_TOKEN=...        # 画面の「APIトークン」で作ります
fumibako send report.csv --server https://files.example.com
fumibako receive --dir ./in     # リンクを尋ねるので、鍵がシェルの履歴に残りません
```

## できないこと

使い始める前に知っておいてください。

- **画面のプログラムはサーバーから届きます。** サーバーを握った人がプログラムそのものを書き換えれば、鍵を盗めます。Fumibako が守るのは、ディスクやバックアップ、データベースの流出と、運営者ののぞき見です。積極的に攻撃する運営者からは守れません。リリースごとに画面の全ファイルの SHA-256 を公開していて、`verify-assets` で、サーバーから届いたものと照合できます。
- **ウイルスは見逃すことがあります。** サーバーは中身を読めないので、受け取る人のブラウザが保存の前に [Kanshiki](https://github.com/ikenokazuki/kanshiki) で調べ、ウイルスの疑いがあれば保存してよいかを尋ねます。新しい Windows のウイルスのうち気付けたのは約半分（2026 年 11〜12 月で 52%）で、ウイルス対策ソフトの代わりにはなりません。コマンドでの受け取りでは調べません。
- **初回のリンクは秘密です。** 相手より先に相手の受信箱を見られる人は、最初の 1 回を開けてしまいます。特に大事なファイルは、初回のリンクを別の方法で送ってください。
- **失ったパスキーは戻せません。** それまでのファイルは誰にも開けなくなります。端末の間で同期されるパスキーを使うか、登録し直してください。
- **誰が、いつ、どれだけ送ったかはサーバーに見えます。** 見えるのはアドレス、日時、大きさです。ファイル名と中身は見えません。
- **外部の監査は受けていません。** 使っている耐量子暗号のライブラリも同じです。X-Wing は IETF の草案の段階です。

設計は[仕組み](docs/HOW_IT_WORKS.ja.md)、詳しくは[安全性の考え方](docs/THREAT_MODEL.ja.md)を見てください。どのサーバーでも、画面の下のリンクから同じ内容を読めます。

## 必要なもの

| | |
| :-- | :-- |
| ブラウザ | 最近の Chrome・Edge・Safari・Firefox と、PRF 拡張に対応したパスキーの保存先。対応していないときは画面で知らせて止まります。ブラウザによっては、パスキーを保存した後に初めて分かります。そのパスキーは消してかまいません |
| 送る人 | そのサーバーに登録したパスキー。コマンドでは API トークン |
| サーバー | Linux（amd64 か arm64）と Docker か Podman、または Node.js 22.13 以上。メモリ 512 MB |
| 上限 | 1 回に 1 GB・200 ファイル、期限は 30 日まで、宛先は一度に 20 人まで |

## 参加する

不具合の報告、翻訳、パスキーの保存先ごとの動作の報告、暗号の形式の査読を歓迎します。[CONTRIBUTING.md](CONTRIBUTING.md) と [ROADMAP.md](ROADMAP.md) を見てください。日本語の issue でかまいません。セキュリティの問題は、公開の issue ではなく [SECURITY.md](SECURITY.md) の方法で知らせてください。

文箱（ふみばこ）は、手紙を入れて人の手で運んだ漆塗りの箱です。

## ライセンス

[Apache License 2.0](LICENSE)。有料版も、利用状況の送信もありません。
