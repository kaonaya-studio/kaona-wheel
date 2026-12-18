// A bubble selector whose options sit on more than one row is marked data-wrapped: the sliding
// bubble only knows a single row, so the chosen option carries the glass itself then.
(function () {
  function mark(seg) {
    var bs = seg.querySelectorAll(":scope > button");
    var wrapped = bs.length > 1 && bs[0].offsetTop !== bs[bs.length - 1].offsetTop;
    if (wrapped) seg.setAttribute("data-wrapped", ""); else seg.removeAttribute("data-wrapped");
  }
  var ro = new ResizeObserver(function (es) { es.forEach(function (e) { mark(e.target); }); });
  function adopt() {
    document.querySelectorAll(".k-seg:not([data-k-wrap])").forEach(function (s) {
      s.setAttribute("data-k-wrap", "");
      ro.observe(s); mark(s);
    });
  }
  new MutationObserver(adopt).observe(document.documentElement, { subtree: true, childList: true });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", adopt); else adopt();
})();
