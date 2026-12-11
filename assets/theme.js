/* Theme bootstrap. Runs in <head>, before the first paint, so a dark desktop
   never flashes white. The chrome and the internal pages then apply the
   person's own setting, which wins over the desktop's. */
(function () {
  var media = window.matchMedia('(prefers-color-scheme: dark)');
  var preference = 'system';

  function paint() {
    var dark = preference === 'dark' || (preference !== 'light' && media.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    return document.documentElement.dataset.theme;
  }

  window.yophTheme = {
    apply: function (next) {
      preference = next === 'light' || next === 'dark' ? next : 'system';
      return paint();
    },
    current: function () {
      return document.documentElement.dataset.theme;
    },
  };

  paint();
  if (media.addEventListener) {
    media.addEventListener('change', function () {
      if (preference === 'system') paint();
    });
  }
})();
