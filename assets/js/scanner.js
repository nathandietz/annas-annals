'use strict';
function createCameraPreview(readerId) {
  let frame = null, canvas = null, preview = null, drawFrame = null;
  function cancelFrame() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  }
  function stop() {
    cancelFrame();
    drawFrame = null;
    preview?.classList.remove('canvas-ready');
    canvas?.remove(); canvas = null; preview = null;
  }
  function start() {
    stop();
    if (typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined') return;
    const reader = document.getElementById(readerId);
    preview = reader?.parentElement;
    if (!preview) return;
    canvas = document.createElement('canvas');
    canvas.className = 'camera-canvas';
    const ctx = canvas.getContext('2d');
    if (!ctx) { canvas = null; preview = null; return; }
    preview.append(canvas);
    drawFrame = () => {
      const video = reader.querySelector('video');
      const width = preview.clientWidth, height = preview.clientHeight;
      if (video?.readyState >= 2 && video.videoWidth && video.videoHeight && width && height) {
        const ratio = width / height, sourceWidth = Math.min(video.videoWidth, video.videoHeight * ratio);
        const sourceHeight = Math.min(video.videoHeight, video.videoWidth / ratio);
        const outWidth = Math.round(sourceWidth), outHeight = Math.round(sourceHeight);
        if (canvas.width !== outWidth || canvas.height !== outHeight) { canvas.width = outWidth; canvas.height = outHeight; }
        try {
          ctx.drawImage(video, (video.videoWidth - sourceWidth) / 2, (video.videoHeight - sourceHeight) / 2, sourceWidth, sourceHeight, 0, 0, outWidth, outHeight);
          preview.classList.add('canvas-ready');
        } catch { preview.classList.remove('canvas-ready'); }
      }
    };
    const draw = () => {
      drawFrame();
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
  }
  function freeze() {
    if (!drawFrame) start();
    cancelFrame();
    drawFrame?.();
  }
  return { start, freeze, stop };
}

async function boostBarcodeContrast(file) {
  const image = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  try {
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    // A dark threshold preserves narrow spaces between the printed bars.
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const rgba = pixels.data;
    for (let i = 0; i < rgba.length; i += 4) {
      const value = (rgba[i] + rgba[i + 1] + rgba[i + 2]) / 3 < 100 ? 0 : 255;
      rgba[i] = rgba[i + 1] = rgba[i + 2] = value;
    }
    context.putImageData(pixels, 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    return blob && new File([blob], 'barcode.png', { type: blob.type });
  } finally {
    image.close();
    canvas.width = canvas.height = 0;
  }
}

/* Keep camera objects in this closure rather than in UI state. Serialize
 * camera/file operations so closing a modal or choosing a photo during startup
 * is safe. */
function createLibraryScanner(readerId = 'universal-qr-reader') {
  let instance = null;
  let queue = Promise.resolve();
  let session = 0;
  let holdTimer = null, retained = false, deliver = () => {};
  const preview = createCameraPreview(readerId);

  function cancelHold() {
    if (holdTimer !== null) clearTimeout(holdTimer);
    holdTimer = null;
    retained = false;
  }

  function enqueue(work) {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }

  async function release(keepFrame = false) {
    if (!keepFrame) preview.stop();
    if (!instance) return;
    if (instance.isScanning) await instance.stop();
    instance.clear();
    instance = null;
  }

  function create() {
    if (typeof Html5Qrcode === 'undefined') {
      throw new Error('Scanner could not load. Check your connection and reload this page.');
    }
    const formats = Html5QrcodeSupportedFormats;
    return new Html5Qrcode(readerId, {
      formatsToSupport: [formats.QR_CODE, formats.EAN_13, formats.EAN_8,
        formats.UPC_A, formats.UPC_E, formats.CODE_128, formats.CODE_39],
      verbose: false
    });
  }

  function cameraError(error) {
    const message = String(error && (error.name || error.message) || error);
    if (/NotAllowed|Permission|denied/i.test(message)) {
      const denied = new Error('Camera access was denied. Allow camera access in your browser’s site settings, then try again. You can also scan a photo below.');
      denied.name = 'NotAllowedError';
      return denied;
    }
    if (/NotFound|DevicesNotFound/i.test(message)) {
      return new Error('No camera was found. Connect a camera or scan a photo below.');
    }
    if (/NotReadable|TrackStart/i.test(message)) {
      return new Error('The camera is busy. Close other apps or tabs using it and try again.');
    }
    return new Error('Could not start the camera. Try again or scan a photo below.');
  }

  return {
    start(onDecoded, onStatus) {
      const current = ++session;
      const reuse = retained;
      cancelHold();
      return enqueue(async () => {
        if (current !== session) return;
        let accepted = false;
        deliver = text => {
          if (current !== session || accepted) return;
          accepted = true;
          onDecoded(text);
        };
        if (reuse && instance?.isScanning) {
          preview.start();
          instance.resume();
          onStatus('Keep the entire barcode in view, including blank space at both ends. Hold steady in good light.');
          return;
        }
        await release();
        if (current !== session) return;
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
          throw new Error('Camera scanning needs HTTPS and a supported browser. Open the GitHub Pages site, or scan a photo below.');
        }
        instance = create();
        const success = text => deliver(text);
        // No qrbox: ISBN/EAN barcodes need their entire width and quiet margins.
        const config = { fps: 10, videoConstraints: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 }, height: { ideal: 720 }
        } };
        onStatus('Starting camera…');
        try {
          await instance.start({ facingMode: 'environment' }, config, success, () => {});
        } catch (error) {
          if (current !== session) return;
          // A desktop may only have a user-facing webcam. Never retry a denied permission.
          if (!/Overconstrained|ConstraintNotSatisfied|NotFound/i.test(String(error?.name || error))) throw error;
          await instance.start({ facingMode: 'user' }, { fps: 10 }, success, () => {});
        }
        if (current !== session) { await release(); return; }
        if (!retained) preview.start();
        onStatus('Keep the entire barcode in view, including blank space at both ends. Hold steady in good light.');
      }).catch(async error => {
        if (current !== session) return;
        await enqueue(() => release());
        throw /HTTPS|could not load/.test(error.message || '') ? error : cameraError(error);
      });
    },

    scanFile(file) {
      cancelHold();
      const current = ++session;
      return enqueue(async () => {
        await release();
        if (current !== session) return null;
        instance = create();
        try {
          const text = await instance.scanFile(file, true);
          return current === session ? text : null;
        } catch (originalError) {
          if (current !== session) return null;
          try {
            const enhanced = await boostBarcodeContrast(file);
            if (current !== session) return null;
            if (enhanced) {
              const text = await instance.scanFile(enhanced, false);
              if (current !== session) return null;
              const isbn = normalizeIsbn(text);
              if (isbn) return isbn;
            }
          } catch {
            // Keep the original scan error if the adjusted photo cannot be read.
          }
          if (current !== session) return null;
          throw originalError;
        } finally {
          if (current === session) await release();
        }
      });
    },

    hold(duration) {
      cancelHold();
      if (!instance?.isScanning) return;
      preview.freeze();
      instance.pause(false);
      retained = true;
      holdTimer = setTimeout(() => { this.stop({ keepFrame: true }).catch(() => {}); }, duration);
    },

    stop({ keepFrame = false } = {}) {
      cancelHold();
      ++session;
      return enqueue(() => release(keepFrame));
    }
  };
}
