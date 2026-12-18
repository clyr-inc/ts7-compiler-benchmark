# ts7-compiler-benchmark

TypeScript 5.9.3 / 6.0.3 / 7.1.2 の型チェック・出力・インクリメンタル更新・モノレポ（Project References）の速度とメモリ消費量、および `tsconfig.json` / Compiler API の互換性を比較検証するための再現リポジトリです。

## 検証内容

- **Monolith（603ファイル / 37,925行）**
  - コールド型チェック（`tsc --noEmit`）および `--singleThreaded`
  - コールドビルド（JS + `.d.ts` 出力）
  - インクリメンタル型チェック（変更なし / 末尾ファイル1行変更 / 共通型ファイル変更）
- **Monorepo（8パッケージの Project References / 648ファイル / 19,688行）**
  - コールドビルド（`tsc -b --force`）および `--singleThreaded`
- **互換性チェック（`fixtures/compat/`）**
  - `moduleResolution: "node"`
  - `target: "es5"`
  - `strict` 未指定時の暗黙デフォルト変更
  - `baseUrl` の廃止と `paths` への置き換え

## コンテナ隔離での再現手順

依存パッケージ取得と実行を分離し、実行時は `--network=none` で外部通信を遮断して動かします。

### 1. 比較対象のコンパイラをコンテナ内で取得

```bash
docker run --rm --cap-drop=ALL --security-opt=no-new-privileges \
  -v "$PWD:/work" -w /work node:22-slim bash -c '
    mkdir -p compilers/v5 compilers/v6 compilers/v7
    npm --prefix compilers/v5 install --no-save --ignore-scripts typescript@5.9.3
    npm --prefix compilers/v6 install --no-save --ignore-scripts typescript@6.0.3
    npm --prefix compilers/v7 install --no-save --ignore-scripts typescript@7.1.2
  '
```

### 2. オフラインコンテナでフィクスチャ生成と計測を実行

```bash
docker run --rm --network=none --cap-drop=ALL --security-opt=no-new-privileges \
  -v "$PWD:/work" -w /work node:22-slim bash -c '
    node generate-fixtures.mjs && node run-benchmarks.mjs
  '
```

## ライセンス

MIT
