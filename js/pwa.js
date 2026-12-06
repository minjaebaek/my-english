export function setupPWA($, toast) {
  let installPrompt;
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    installPrompt = event;
    $("install").hidden = false;
  });
  $("install").addEventListener("click", async () => {
    if (!installPrompt) return;
    const prompt = installPrompt;
    installPrompt = null;
    $("install").hidden = true;
    try {
      await prompt.prompt();
    } catch {
      toast("브라우저 메뉴에서 앱 설치를 선택해 주세요.");
    }
  });
  window.addEventListener("appinstalled", () => {
    installPrompt = null;
    $("install").hidden = true;
  });

  if (!("serviceWorker" in navigator) || !window.isSecureContext) {
    $("offline-status").textContent = "설치와 오프라인 실행은 HTTPS 또는 localhost에서 사용할 수 있습니다.";
    return;
  }
  const serviceWorker = navigator.serviceWorker;
  let applying = false;
  serviceWorker.addEventListener("controllerchange", () => {
    if (applying) location.reload();
  });
  serviceWorker.register("./sw.js").then(registration => {
    function showUpdate() {
      $("update").hidden = !(registration.waiting && serviceWorker.controller);
    }
    function watch(worker) {
      worker?.addEventListener("statechange", showUpdate);
    }
    watch(registration.installing);
    registration.addEventListener("updatefound", () => watch(registration.installing));
    serviceWorker.addEventListener("controllerchange", showUpdate);
    showUpdate();
    $("apply-update").addEventListener("click", () => {
      if (!registration.waiting) return;
      applying = true;
      registration.waiting.postMessage({ type: "ACTIVATE_UPDATE" });
    });
    return serviceWorker.ready;
  }).then(() => {
    $("offline-status").textContent = "오프라인 사용 준비가 완료됐어요.";
  }).catch(() => {
    $("offline-status").textContent = "오프라인 준비에 실패했습니다. 온라인 상태에서 새로고침해 주세요.";
  });
}
