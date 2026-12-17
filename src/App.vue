<script setup>
import TextDiffTool from './components/TextDiffTool.vue'
</script>

<template>
  <div class="td-app">
    <header class="td-bar">
      <div class="td-bar__inner">
        <div class="td-brand">
          <span class="td-brand__mark" aria-hidden="true"><i /><i /></span>
          <span class="td-brand__text">
            <b>文本代码比对</b>
            <em>Text &amp; Code Diff</em>
          </span>
        </div>
        <span class="td-bar__tag">本地运行 · 无需登录 · 代码不上传</span>
      </div>
    </header>

    <main class="td-main">
      <TextDiffTool />
    </main>
  </div>
</template>
