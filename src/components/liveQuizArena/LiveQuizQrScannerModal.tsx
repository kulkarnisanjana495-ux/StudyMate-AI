import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Html5Qrcode, type CameraDevice } from 'html5-qrcode';
import { Camera, CameraOff, CheckCircle2, RotateCcw, AlertCircle, X, Keyboard } from 'lucide-react';
import { Button } from '../ui/Button';
import { Alert } from '../ui/Alert';
import { extractLiveQuizJoinCode } from '../../services/liveQuizArena/liveQuizArenaService';

export interface LiveQuizQrScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onScanSuccess: (joinCode: string) => void;
  onSwitchToManual?: () => void;
}

export const LiveQuizQrScannerModal: React.FC<LiveQuizQrScannerModalProps> = ({
  isOpen,
  onClose,
  onScanSuccess,
  onSwitchToManual,
}) => {
  const [cameras, setCameras] = useState<CameraDevice[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');
  const [isInitializing, setIsInitializing] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [invalidCodeWarning, setInvalidCodeWarning] = useState('');
  const [detectedCode, setDetectedCode] = useState<string | null>(null);

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const containerId = 'live-quiz-qr-scanner-viewport';
  const warningTimerRef = useRef<number | null>(null);
  const isStoppingRef = useRef<boolean>(false);

  // Safe scanner cleanup
  const stopScanner = useCallback(async () => {
    if (isStoppingRef.current) return;
    isStoppingRef.current = true;
    try {
      if (scannerRef.current) {
        if (scannerRef.current.isScanning) {
          await scannerRef.current.stop();
        }
        scannerRef.current.clear();
      }
    } catch {
      // Ignore stop errors if already stopped
    } finally {
      scannerRef.current = null;
      setIsScanning(false);
      isStoppingRef.current = false;
    }
  }, []);

  const handleDecoded = useCallback(
    (decodedText: string) => {
      if (!decodedText || detectedCode) return;

      const code = extractLiveQuizJoinCode(decodedText);
      if (code) {
        setDetectedCode(code);
        setInvalidCodeWarning('');
        void stopScanner().then(() => {
          onScanSuccess(code);
        });
      } else {
        setInvalidCodeWarning('The scanned QR code is not a valid Live Quiz Arena join code.');
        if (warningTimerRef.current) {
          window.clearTimeout(warningTimerRef.current);
        }
        warningTimerRef.current = window.setTimeout(() => {
          setInvalidCodeWarning('');
        }, 4000);
      }
    },
    [detectedCode, onScanSuccess, stopScanner]
  );

  const startScanningWithCamera = useCallback(
    async (cameraId: string) => {
      if (!isOpen) return;
      await stopScanner();

      const element = document.getElementById(containerId);
      if (!element) return;

      try {
        setIsInitializing(true);
        setCameraError('');
        setPermissionDenied(false);

        const html5QrCode = new Html5Qrcode(containerId);
        scannerRef.current = html5QrCode;

        await html5QrCode.start(
          cameraId,
          {
            fps: 10,
            qrbox: (viewfinderWidth, viewfinderHeight) => {
              const edge = Math.min(viewfinderWidth, viewfinderHeight);
              const box = Math.max(180, Math.floor(edge * 0.72));
              return { width: box, height: box };
            },
            aspectRatio: 1.0,
          },
          (text) => handleDecoded(text),
          () => {
            // Ignore frame-level parse errors while scanning
          }
        );

        setIsScanning(true);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (
          err instanceof Error &&
          (err.name === 'NotAllowedError' ||
            err.name === 'PermissionDeniedError' ||
            message.toLowerCase().includes('permission'))
        ) {
          setPermissionDenied(true);
          setCameraError('Camera access was denied. Please allow camera permissions in your browser or enter the code manually.');
        } else if (
          err instanceof Error &&
          (err.name === 'NotFoundError' ||
            err.name === 'DevicesNotFoundError' ||
            message.toLowerCase().includes('not found'))
        ) {
          setCameraError('No camera found on your device. Please use manual code entry.');
        } else {
          setCameraError(message || 'Could not access the camera. Please enter the code manually.');
        }
      } finally {
        setIsInitializing(false);
      }
    },
    [isOpen, handleDecoded, stopScanner]
  );

  // Initialize camera list and start default camera when modal opens
  useEffect(() => {
    let active = true;

    if (!isOpen) {
      void stopScanner();
      setDetectedCode(null);
      setInvalidCodeWarning('');
      setCameraError('');
      setPermissionDenied(false);
      return;
    }

    const initCameras = async () => {
      try {
        setIsInitializing(true);
        setCameraError('');
        setPermissionDenied(false);

        // Small delay to ensure the modal DOM element is rendered
        await new Promise((resolve) => setTimeout(resolve, 80));
        if (!active) return;

        const devices = await Html5Qrcode.getCameras();
        if (!active) return;

        if (!devices || devices.length === 0) {
          setCameraError('No camera devices detected on this device. Please enter the quiz code manually.');
          setIsInitializing(false);
          return;
        }

        setCameras(devices);

        // Prefer back / environment / rear camera for mobile convenience
        const backCamera = devices.find((d) =>
          /back|rear|environment|world/i.test(d.label)
        );
        const chosen = backCamera ? backCamera.id : devices[0].id;
        setSelectedCameraId(chosen);

        if (active) {
          await startScanningWithCamera(chosen);
        }
      } catch (err: unknown) {
        if (!active) return;
        const message = err instanceof Error ? err.message : String(err);
        if (
          err instanceof Error &&
          (err.name === 'NotAllowedError' ||
            err.name === 'PermissionDeniedError' ||
            message.toLowerCase().includes('permission'))
        ) {
          setPermissionDenied(true);
          setCameraError('Camera access permission was denied. Please grant camera permission to scan the QR code.');
        } else {
          setCameraError(message || 'Unable to initialize device cameras.');
        }
        setIsInitializing(false);
      }
    };

    void initCameras();

    return () => {
      active = false;
      if (warningTimerRef.current) {
        window.clearTimeout(warningTimerRef.current);
      }
      void stopScanner();
    };
  }, [isOpen, startScanningWithCamera, stopScanner]);

  // Handle camera switch
  const switchCamera = async (newId: string) => {
    setSelectedCameraId(newId);
    await startScanningWithCamera(newId);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="flex min-h-full items-center justify-center p-4 text-center">
        {/* Backdrop */}
        <div
          className="fixed inset-0 bg-slate-950/70 backdrop-blur-xs transition-opacity"
          onClick={() => {
            void stopScanner().then(onClose);
          }}
        />

        {/* Modal Dialog */}
        <div className="relative z-10 w-full max-w-md transform overflow-hidden rounded-2xl border border-slate-200 bg-white p-6 text-left shadow-2xl transition-all dark:border-slate-800 dark:bg-slate-900">
          {/* Header */}
          <div className="flex items-start justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
            <div>
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-400">
                  <Camera className="h-4 w-4" />
                </div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Scan Quiz QR Code
                </h3>
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Point your camera at the QR code displayed on the host's screen.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                void stopScanner().then(onClose);
              }}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-300 transition"
              aria-label="Close scanner"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Feedback & Error Alerts */}
          <div className="mt-4 space-y-2">
            {detectedCode && (
              <Alert variant="success" title="Quiz Code Detected">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  <span>Joining session with code <strong>{detectedCode}</strong>…</span>
                </div>
              </Alert>
            )}

            {invalidCodeWarning && (
              <Alert variant="warning" title="Unrecognized QR Code">
                {invalidCodeWarning}
              </Alert>
            )}

            {cameraError && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
                <div className="flex items-start gap-3">
                  <CameraOff className="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
                  <div className="space-y-1 text-xs">
                    <p className="font-semibold">{permissionDenied ? 'Camera Access Blocked' : 'Camera Unavailable'}</p>
                    <p className="text-slate-600 dark:text-slate-300">{cameraError}</p>
                    {permissionDenied && (
                      <p className="pt-1 text-[11px] text-slate-500 dark:text-slate-400">
                        To enable camera: click the camera/lock icon in your browser's address bar and set Camera to "Allow", then reload or enter code manually.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Camera Viewport */}
          <div className="relative mt-4 aspect-square w-full overflow-hidden rounded-xl border border-slate-200 bg-black dark:border-slate-800">
            {/* html5-qrcode video viewport attaches here */}
            <div id={containerId} className="h-full w-full" />

            {/* Custom Scanner Frame Overlay */}
            {isScanning && !detectedCode && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-6">
                <div className="relative h-56 w-56">
                  {/* Corner brackets */}
                  <div className="absolute top-0 left-0 h-7 w-7 border-t-3 border-l-3 border-indigo-500 rounded-tl-lg" />
                  <div className="absolute top-0 right-0 h-7 w-7 border-t-3 border-r-3 border-indigo-500 rounded-tr-lg" />
                  <div className="absolute bottom-0 left-0 h-7 w-7 border-b-3 border-l-3 border-indigo-500 rounded-bl-lg" />
                  <div className="absolute bottom-0 right-0 h-7 w-7 border-b-3 border-r-3 border-indigo-500 rounded-br-lg" />

                  {/* Animated laser scan bar */}
                  <div className="absolute inset-x-2 top-0 h-0.5 bg-gradient-to-r from-transparent via-indigo-400 to-transparent shadow-[0_0_8px_rgba(99,102,241,0.8)] animate-pulse" />
                </div>
                <span className="mt-3 rounded-full bg-slate-900/80 px-3 py-1 text-[11px] font-medium text-slate-200 backdrop-blur-xs">
                  Align QR code inside the frame
                </span>
              </div>
            )}

            {/* Loading / Initializing State */}
            {isInitializing && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/80 text-white p-4">
                <div className="h-8 w-8 animate-spin rounded-full border-2 border-indigo-500 border-t-transparent" />
                <p className="mt-3 text-xs text-slate-300">Starting camera preview…</p>
              </div>
            )}

            {/* Fallback overlay when error / no camera */}
            {cameraError && !isInitializing && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/90 p-6 text-center text-slate-300">
                <CameraOff className="h-10 w-10 text-slate-500 mb-2" />
                <p className="text-xs font-medium">Camera feed could not be opened</p>
                <p className="mt-1 text-[11px] text-slate-400">Use manual entry to type the 12-character join code.</p>
              </div>
            )}
          </div>

          {/* Footer controls: Camera switch and Manual entry switch */}
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            {cameras.length > 1 && isScanning ? (
              <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                <RotateCcw className="h-3.5 w-3.5 text-slate-400" />
                <select
                  value={selectedCameraId}
                  onChange={(e) => void switchCamera(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  {cameras.map((c, idx) => (
                    <option key={c.id} value={c.id}>
                      {c.label || `Camera ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2 justify-end">
              {onSwitchToManual && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    void stopScanner().then(() => {
                      onClose();
                      onSwitchToManual();
                    });
                  }}
                  className="flex items-center gap-1.5 text-xs"
                >
                  <Keyboard className="h-3.5 w-3.5" />
                  Enter code manually
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  void stopScanner().then(onClose);
                }}
                className="text-xs"
              >
                Cancel
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
