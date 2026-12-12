Component({
  properties: {
    disabled: { type: Boolean, value: false },
    loading: { type: Boolean, value: false },
  },

  methods: {
    onTap() {
      if (this.data.disabled || this.data.loading) return
      this.triggerEvent('press')
    }
  }
})
