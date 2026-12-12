Page({
  data: { message: '', count: 0 },

  inputMessage(event) {
    this.setData({ message: event.detail.value })
  },

  increment() {
    this.setData({ count: this.data.count + 1 })
  },

  openDetails() {
    wx.navigateTo({ url: '/pages/detail/index?from=home' })
  },
})
