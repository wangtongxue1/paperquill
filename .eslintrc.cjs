module.exports = {
  root: true,
  env: { browser: true, es2022: true, node: true },
  parser: '@typescript-eslint/parser',
  parserOptions: { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true } },
  plugins: ['@typescript-eslint', 'react-hooks'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
    'plugin:react-hooks/recommended',
  ],
  rules: {
    // 手写 deps 较多：先以警告运行，让已有的 eslint-disable 注释真正生效。
    'react-hooks/exhaustive-deps': 'warn',
    // 项目刻意保留 4 处 any（均有注释说明理由），交给 TS strict 把关。
    '@typescript-eslint/no-explicit-any': 'off',
    '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
  },
  ignorePatterns: ['dist', 'dist-desktop', 'node_modules', 'src-tauri', 'tools', 'tests', '*.cjs'],
};
