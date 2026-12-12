Page({
  data: { status: 'idle', items: [] },

  requestList() {
    this.setData({ status: 'loading', items: [] })
    wx.request({
      url: 'http://127.0.0.1:1/list',
      success: response => {
        if (response.statusCode !== 200) {
          this.setData({ status: 'error' })
          return
        }
        const items = response.data.items
        this.setData({ status: items.length ? 'ready' : 'empty', items })
      },
      fail: () => this.setData({ status: 'offline' })
    })
  },

  load(event) {
    const scenario = event.currentTarget.dataset.scenario
    clearTimeout(this.timer)
    this.setData({ status: 'loading', items: [] })
    this.timer = setTimeout(() => {
      if (scenario === 'error') {
        this.setData({ status: 'error' })
      } else if (scenario === 'empty') {
        this.setData({ status: 'empty' })
      } else {
        const items = Array.from({ length: 65 }, (_, index) => '列表项 ' + (index + 1))
        this.setData({ status: 'ready', items })
      }
    }, scenario === 'slow' ? 1200 : 250)
  },

  onHide() {
    clearTimeout(this.timer)
    this.setData({ status: 'idle', items: [] })
  },

  onUnload() {
    clearTimeout(this.timer)
  }
})
