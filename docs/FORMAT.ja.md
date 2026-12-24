# ファイル形式 バージョン 1

Fumibako の送信物を作ったり開いたりするプログラムに必要なことを、すべて書いています。見本の実装は `shared/`、検証用の値は `tests/fixtures/format-v1.json` にあります。英語版と食い違うときは、[英語版](FORMAT.md)が正です。

## 書き方

- `‖` はバイト列をつなぐ記号です。文字は UTF-8 です。`u32be(n)` は 4 バイト、`u56be(n)` は 7 バイトの、上の桁から並べた整数です。
- `L(name)` は、`fumibako/v1/` に `name` を続けた文字列です。
- `HKDF(ikm, salt, info)` は、出力 32 バイトの HKDF-SHA-256 です。
- `AEAD(key, nonce, aad, plaintext)` は XChaCha20-Poly1305 です。ノンスは 24 バイトで、末尾に 16 バイトの認証タグが付きます。
- `box(key, aad, plaintext)` は `nonce ‖ AEAD(key, nonce, aad, plaintext)` で、ノンスは乱数です。
- URL と JSON の中のバイナリは、詰め物のない base64url です。

## 送信物

送信物には、サーバーが選ぶ 16 バイトの乱数 `id` と、送る人のブラウザが選ぶ 32 バイトの乱数 `PK`（鍵の元）があります。ほかの鍵はすべて `PK` から導くので、届け先に渡すのは `PK` だけで済みます。

| 鍵 | 導き方 |
| :-- | :-- |
| ファイル *i*（0 から） | `HKDF(PK, id, L("file") ‖ u32be(i))` |
| 目録 | `HKDF(PK, id, L("manifest"))` |

### ファイル

```
0x01 ‖ prefix(16 random bytes) ‖ chunk 0 ‖ chunk 1 ‖ … ‖ last chunk
chunk n = AEAD(file key, prefix ‖ u56be(n) ‖ last, "", plaintext n)
```

最後を除くどの塊（chunk）も、平文ちょうど 1 MiB です。`last` は、最後の塊が `0x01`、ほかは `0x00` です。空のファイルは、空の最後の塊を 1 つ持ちます。長さが 1 MiB の倍数のファイルは、中身の詰まった塊が最後になり、空の塊は付きません。

読む側は、塊が 1 つでも失敗したとき、最後の印のある塊がないままデータが終わったとき、その塊の後にデータが続いたときに、ファイル全体を拒まなければなりません。最後の塊を確かめる前に、完成したファイルとして平文を渡してはいけません。

### 目録

`box(manifest key, L("manifest") ‖ id, JSON)` です。JSON は次の形です。

```json
{ "v": 1, "message": "text", "files": [{ "name": "a.pdf", "size": 123, "type": "application/pdf" }] }
```

`size` は平文の長さで、読む側は必ず確かめます。`name` は送る人が決めた文字列なので、保存先に使う前に安全な形に直さなければなりません（`shared/filenames.ts`）。

## 人のために `PK` を包む

人はそれぞれ X-Wing の鍵の組を持ちます（ML-KEM-768 と X25519、[draft-connolly-cfrg-xwing-kem](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/)）。公開鍵は 1216 バイトです。

```
(ct, ss) = X-Wing.Encapsulate(public key)
info     = L("wrap") ‖ purpose ‖ 0x00 ‖ id
wrapped  = 0x01 ‖ ct(1120) ‖ box(HKDF(ss, SHA-256(public key), info), info, secret)
```

`purpose` は `sender`、`recipient`、`audit` のどれかです。送る人のブラウザは、`PK` を自分のためにも包みます。普通のリンクの鍵も同じように包むので、あとから相手を足したり、リンクを表示し直したりできます。初回の登録用のリンクの鍵だけは、別の形で残します（後述）。

### パスキーから鍵の組を作る

WebAuthn の PRF 拡張に `SHA-256("fumibako/prf/v1")` を渡します。32 バイトの出力を `P` として、次のように作ります。

```
seed = HKDF(P, "", L("user-key") ‖ role ‖ 0x00 ‖ organization id)
```

`role` は `member`、`recipient`、`audit` のどれかです。`seed` は、X-Wing の 32 バイトの秘密鍵です。`P`、`seed`、秘密鍵は、ブラウザの外に出ません。

## リンク

リンクは `https://<server>/l/<grant id>#<LK>` です。`LK` は 32 バイトの乱数です。ブラウザは `#` の後ろを送りません。

```
S          = LK                                   without a passphrase
S          = LK ‖ Argon2id(NFKC(passphrase), salt) with one
auth token = HKDF(S, id, L("link-auth"))
wrap key   = HKDF(S, id, L("link-wrap"))
link box   = box(wrap key, L("link-box") ‖ id, PK)
```

Argon2id は、64 MiB、3 回、並列 1、ソルト 16 バイト、出力 32 バイトです。開くときに送るのは auth token だけで、サーバーは `SHA-256(auth token)` だけを保存します。

## 初めての相手への送信

登録用のリンクは `https://<server>/e/<grant id>#<LK>` で、合言葉は付きません。受け取る人がコードを確かめ、パスキーを作ると、ブラウザは新しい公開鍵に次のタグを付けて送ります。

```
enroll key = HKDF(LK, id, L("enroll"))
tag        = HMAC-SHA-256(enroll key, L("enrollment") ‖ organization id ‖ 0x00 ‖ id ‖ lower-case address ‖ 0x00 ‖ public key)
```

このタグを作れるのは、リンクを持っていた人だけです。送る人は、自分だけが作れる箱に `LK` を残します。

```
sent key = HKDF(P, "", L("sent-enroll") ‖ organization id)
sent box = box(sent key, L("sent-enroll-box") ‖ id ‖ lower-case address, LK)
```

代わりに送る人の公開鍵で包んではいけません。それは誰にでもできるので、サーバーが自分で選んだ `LK` を使い、好きな公開鍵を「証明」できてしまいます。

次に送る前に、送る人のブラウザは箱を開け、タグを確かめ、指紋 `SHA-256(public key)` を覚えます。箱が開かないときやタグが違うときは、その鍵を拒まなければなりません。証明された鍵が、覚えていた鍵に代わったときは、古い指紋を「使い終わり」として覚え、二度と受け入れません。

覚えた指紋は、`box(HKDF(P, "", L("pins") ‖ organization id), L("pins-box"), JSON)` としてサーバーに置きます。JSON は `{ "v": 1, "r": { address: fingerprint }, "a": { audit key id: fingerprint }, "x": { address: [retired fingerprints] } }` です。サーバーは読むことも変えることもできません。古い版を返すことはできますが、指紋がなければ新しい登録用のリンクを送ることになるだけで、確かめていない鍵が使われることはありません。

## 確認番号

`SHA-256(L("confirm") ‖ public key)` の最初の 16 バイトを整数とみなし、10³⁰ で割った余りを、5 桁ずつ区切った 30 桁で表します。監査用の鍵を 2 人で見比べるために使います。全部の桁が合わなければなりません。桁が多いのは、同じ番号になる別の鍵を攻撃者が探せないようにするためです。

## 変更するとき

新しい版では、`L` の先頭の文字列と、版を表すバイトを変えます。バージョン 1 は、これからも読めるようにします。
