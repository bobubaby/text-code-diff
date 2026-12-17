<script setup>
import { onBeforeUnmount, onMounted } from 'vue'

const props = defineProps({
  open: { type: Boolean, default: false },
  title: { type: String, default: '确认操作' },
  body: { type: String, default: '' },
  confirmText: { type: String, default: '确认' }
})

const emit = defineEmits(['confirm', 'cancel'])

function onKeydown(event) {
  if (props.open && event.key === 'Escape') {
    emit('cancel')
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="dialog-mask" @click.self="emit('cancel')">
      <div class="dialog" role="dialog" aria-modal="true" :aria-label="title">
        <h3>{{ title }}</h3>
        <p>{{ body }}</p>
        <div class="dialog__actions">
          <button class="btn btn-secondary btn-sm" type="button" @click="emit('cancel')">取消</button>
          <button class="btn btn-primary btn-sm" type="button" @click="emit('confirm')">
            {{ confirmText }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
