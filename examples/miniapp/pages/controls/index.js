Page({
  data: {
    count: 0,
    disabledCount: 0,
    input: '',
    check: false,
    checkSecond: false,
    selected: [],
    radio: 'first',
    switched: false,
    slider: 10,
    swipeIndex: 0,
    scrollLeft: 0,
    scrollTop: 0,
    longPresses: 0,
    touches: 0,
    modal: 'closed',
    delayed: false,
    rows: Array.from({ length: 65 }, (_, index) => index + 1),
    options: ['第一项', '第二项'],
    picker: 0
  },

  onUnload() {
    clearTimeout(this.delayTimer)
  },

  onPress() { this.setData({ count: this.data.count + 1 }) },
  onDisabledPress() { this.setData({ disabledCount: this.data.disabledCount + 1 }) },
  onInput(event) { this.setData({ input: event.detail.value }) },
  onCheck(event) {
    const selected = [...event.detail.value].sort()
    this.setData({ check: selected.includes('test'), checkSecond: selected.includes('second'), selected })
  },
  onRadio(event) { this.setData({ radio: event.detail.value }) },
  onSwitch(event) { this.setData({ switched: event.detail.value }) },
  onSlide(event) { this.setData({ slider: event.detail.value }) },
  onSwipe(event) { this.setData({ swipeIndex: event.detail.current }) },
  onLongPress() { this.setData({ longPresses: this.data.longPresses + 1 }) },
  onGestureEnd() { this.setData({ touches: this.data.touches + 1 }) },
  onPicker(event) { this.setData({ picker: Number(event.detail.value) }) },

  onScroll(event) {
    const { scrollLeft, scrollTop } = event.detail
    this.setData({ scrollLeft, scrollTop })
  },

  schedule() {
    this.setData({ delayed: false, scheduled: true })
    this.delayTimer = setTimeout(() => { this.setData({ delayed: true }) }, 450)
  },

  openModal() {
    this.setData({ modal: 'open' }, () => {
      wx.showModal({
        title: '确认示例',
        content: '选择后返回本地示例页面',
        success: result => { this.setData({ modal: result.confirm ? 'confirmed' : 'cancelled' }) },
        fail: () => { this.setData({ modal: 'failed' }) }
      })
    })
  }
})
