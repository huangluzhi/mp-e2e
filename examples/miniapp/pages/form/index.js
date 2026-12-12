Page({
  data: {
    formOpen: false,
    message: '',
    error: '',
    records: [],
  },

  openForm() {
    this.setData({ formOpen: true, message: '', error: '' })
  },

  onInput(event) {
    this.setData({ message: event.detail.value, error: '' })
  },

  submit() {
    const message = this.data.message.trim()
    if (!message) {
      this.setData({ error: '请填写内容' })
      return
    }

    const records = [...this.data.records, { id: this.data.records.length + 1, message }]
    this.setData({ records, formOpen: false, message: '', error: '' })
  },

  clearRecords() {
    this.setData({ records: [] })
  },
})
