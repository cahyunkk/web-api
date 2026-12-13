/* WANGHOST — app.js: sakelar tema, salin token, polling status top up */
(function () {
  // sakelar tema (opsional; default ikut perangkat)
  var saved = localStorage.getItem('wh-theme');
  if (saved === 'light' || saved === 'dark') document.documentElement.setAttribute('data-theme', saved);

  // tombol ganti tema di footer bila ada
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-act="theme"]');
    if (t) {
      var cur = document.documentElement.getAttribute('data-theme')
        || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      var next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('wh-theme', next);
      return;
    }
    var c = e.target.closest('[data-copy]');
    if (c) {
      var txt = c.getAttribute('data-copy');
      navigator.clipboard.writeText(txt).then(function () {
        var old = c.textContent; c.textContent = 'Tersalin';
        setTimeout(function () { c.textContent = old; }, 1200);
      });
    }
  });

  // polling status top up
  var poll = document.querySelector('[data-poll-order]');
  if (poll) {
    var orderId = poll.getAttribute('data-poll-order');
    var n = 0;
    var iv = setInterval(function () {
      n++;
      fetch('/api/topup/' + encodeURIComponent(orderId)).then(function (r) { return r.json(); })
        .then(function (d) {
          if (d.status === 'lunas' || d.status === 'gagal' || n > 60) {
            clearInterval(iv);
            location.reload();
          } else {
            poll.textContent = 'Status: ' + (d.status || 'pending') + (d.status === 'menunggu_konfirmasi' ? ' (antre konfirmasi manual)' : '');
          }
        }).catch(function () {});
    }, 3000);
  }
})();
