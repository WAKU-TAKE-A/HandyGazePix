import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { AppButton as Button } from './AppButton';
import {
  AXIS_EXPOSURE_MODE_LABELS,
  AXIS_WHITE_BALANCE_MODE_LABELS,
  CAPTURE_MODE_LABELS,
  FLASH_LABELS,
  FOCUS_MODE_LABELS,
  PHOTO_QUALITY_BALANCE_LABELS,
  captureSettingLabel,
  focusModeLabel,
  sourceKindLabel,
} from '../core/labels';
import type { CaptureSettings, CaptureUnit, ImageSource } from '../core/types';

// Capture-condition editor (image-source tab): source selection plus
// the per-kind CaptureUnit.settings fields. Which fields exist is
// decided by the resolved source kind (core/captureSettings.ts is the
// authority; this screen only offers what that kind can honour):
// - phone / USB UVC: focus mode + VisionCamera settings. AE/AWB lock,
//   ISO and shutter-speed manual control have no VisionCamera API, so
//   they are shown as unsupported, never as settable controls.
// - Axis: no focus control here (the camera's own AF stays as-is);
//   exposure / white-balance modes and the numeric sensor settings,
//   applied via param.cgi around the snapshot.
// - ONVIF: snapshot URI is hand-entered on the source; condition lock
//   (Imaging service) is not implemented, so nothing is settable.
// - image-file / folder: no lock concept at all.
// Numeric fields: empty = key removed (unset, device as-is); an
// invalid value is rejected and the field reverts, never stored.

type SettingsPatch = Partial<CaptureSettings>;

function ChipRow<T extends string | boolean | undefined>({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onPick: (value: T) => void;
}) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.chipRow}>
        {options.map((option) => (
          <Pressable
            key={String(option.value)}
            style={[styles.chip, value === option.value && styles.chipActive]}
            onPress={() => onPick(option.value)}
          >
            <Text>{option.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function NumericField({
  label,
  value,
  placeholder,
  integer,
  min,
  max,
  exclusiveMin,
  onCommit,
}: {
  label: string;
  value: number | undefined;
  placeholder: string;
  integer?: boolean;
  min?: number;
  max?: number;
  exclusiveMin?: boolean;
  onCommit: (value: number | undefined) => void;
}) {
  const [text, setText] = useState(value === undefined ? '' : String(value));
  const [error, setError] = useState<string | null>(null);
  // Follow external changes (source switch pruning, JSON import)
  // instead of keeping a stale local copy.
  useEffect(() => {
    setText(value === undefined ? '' : String(value));
    setError(null);
  }, [value]);
  const commit = () => {
    const trimmed = text.trim();
    if (trimmed === '') {
      setError(null);
      if (value !== undefined) onCommit(undefined);
      return;
    }
    const n = Number(trimmed);
    const rangeText =
      min !== undefined && max !== undefined
        ? `${min}〜${max}${integer ? 'の整数' : ''}`
        : exclusiveMin && min !== undefined
          ? `${min}より大きい${integer ? '整数' : '数値'}`
          : min !== undefined
            ? `${min}以上の${integer ? '整数' : '数値'}`
            : '数値';
    const valid =
      Number.isFinite(n) &&
      (!integer || Number.isInteger(n)) &&
      (min === undefined || (exclusiveMin ? n > min : n >= min)) &&
      (max === undefined || n <= max);
    if (!valid) {
      setError(`${label}は${rangeText}で入力してください（空欄で未設定に戻ります）。入力値は設定していません`);
      setText(value === undefined ? '' : String(value));
      return;
    }
    setError(null);
    setText(String(n));
    if (n !== value) onCommit(n);
  };
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        style={styles.input}
        placeholder={placeholder}
        keyboardType={integer ? 'number-pad' : 'numbers-and-punctuation'}
        autoCapitalize="none"
        autoCorrect={false}
        value={text}
        onChangeText={setText}
        onEndEditing={commit}
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

function ResolutionField({
  value,
  onCommit,
}: {
  value: string | undefined;
  onCommit: (value: string | undefined) => void;
}) {
  const [text, setText] = useState(value ?? '');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setText(value ?? '');
    setError(null);
  }, [value]);
  const commit = () => {
    const trimmed = text.trim().replace(/[×X]/g, 'x');
    if (trimmed === '') {
      setError(null);
      if (value !== undefined) onCommit(undefined);
      return;
    }
    const m = /^(\d+)x(\d+)$/.exec(trimmed);
    if (!m || Number(m[1]) <= 0 || Number(m[2]) <= 0) {
      setError('解像度は「幅x高さ」形式（例: 1920x1080）で入力してください（空欄で未設定に戻ります）。入力値は設定していません');
      setText(value ?? '');
      return;
    }
    setError(null);
    setText(trimmed);
    if (trimmed !== value) onCommit(trimmed);
  };
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.label}>{captureSettingLabel('axisResolution')}</Text>
      <TextInput
        style={styles.input}
        placeholder="空=既定（例: 1920x1080）"
        autoCapitalize="none"
        autoCorrect={false}
        value={text}
        onChangeText={setText}
        onEndEditing={commit}
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

/** Axis 0-100 integer fields, in display order. */
const AXIS_0_100_FIELDS = [
  'axisExposureValue',
  'axisBrightness',
  'axisContrast',
  'axisColorLevel',
  'axisSharpness',
  'axisMaxGain',
  // axisMaxExposureTimeUs sits between maxGain and the balances in
  // display order but is microseconds, not 0-100; rendered separately.
  'axisRedBalance',
  'axisBlueBalance',
] as const;

export function CaptureConditionEditor({
  cap,
  source,
  sourceError,
  onPickSource,
  onChange,
}: {
  cap: CaptureUnit;
  /** Resolved image source (name-first); undefined when unresolvable. */
  source: ImageSource | undefined;
  sourceError?: string;
  /** Opens the image-source SelectionPicker for this condition. */
  onPickSource: () => void;
  onChange: (patch: Partial<CaptureUnit>) => void;
}) {
  const settings = cap.settings ?? {};
  // One settings write path: merge the patch, drop undefined keys, and
  // omit `settings` entirely when nothing remains (no empty object in
  // the JSON).
  const patchSettings = (patch: SettingsPatch) => {
    const next: Record<string, unknown> = { ...settings };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete next[key];
      else next[key] = value;
    }
    onChange({ settings: Object.keys(next).length ? (next as CaptureSettings) : undefined });
  };
  const kind = source?.kind;
  const isCamera = kind === 'phone-back' || kind === 'phone-front' || kind === 'usb-uvc';
  // Keys present in the JSON that this kind cannot honour (hand-edited
  // or imported JSON): show them instead of silently hiding them.
  // Validation reports them as errors; the GUI never creates them.
  const unsupportedPresent = (['aeLock', 'awbLock', 'iso', 'shutterSpeedUs'] as const).filter(
    (key) => settings[key] !== undefined && !(kind === 'axis-vapix' && (key === 'aeLock' || key === 'awbLock')),
  );

  return (
    <View style={{ gap: 8 }}>
      <Text style={styles.label}>画像ソース</Text>
      {sourceError ? <Text style={styles.error}>{sourceError}</Text> : null}
      <Button
        title={source ? `${source.name}（${sourceKindLabel(source.kind)}）` : '画像ソースを選択'}
        onPress={onPickSource}
      />
      {!source ? (
        <Text style={styles.meta}>画像ソースを選ぶと、その種別で設定できる撮像条件が表示されます。</Text>
      ) : isCamera ? (
        <>
          <Text style={styles.label}>フォーカス: {focusModeLabel(cap.focusMode)}</Text>
          <View style={styles.chipRow}>
            {(['tap', 'center', 'continuous', 'manual-distance'] as const).map((mode) => (
              <Pressable
                key={mode}
                style={[styles.chip, cap.focusMode === mode && styles.chipActive]}
                onPress={() => onChange({ focusMode: mode })}
              >
                <Text>{FOCUS_MODE_LABELS[mode]}</Text>
              </Pressable>
            ))}
          </View>
          <ChipRow
            label={captureSettingLabel('captureMode')}
            value={settings.captureMode}
            options={[
              { value: undefined, label: '未設定（静止画）' },
              ...(['photo', 'snapshot'] as const).map((v) => ({ value: v, label: CAPTURE_MODE_LABELS[v] })),
            ]}
            onPick={(v) => patchSettings({ captureMode: v })}
          />
          <NumericField
            label={captureSettingLabel('exposureBias')}
            value={settings.exposureBias}
            placeholder="空=自動（補正なし）。例: -1 / 0.5"
            onCommit={(v) => patchSettings({ exposureBias: v })}
          />
          <NumericField
            label={captureSettingLabel('zoom')}
            value={settings.zoom}
            placeholder="空=指定なし（1倍相当）。例: 2"
            min={0}
            exclusiveMin
            onCommit={(v) => patchSettings({ zoom: v })}
          />
          <ChipRow
            label={captureSettingLabel('flash')}
            value={settings.flash}
            options={[
              { value: undefined, label: '未設定' },
              ...(['off', 'on', 'auto'] as const).map((v) => ({ value: v, label: FLASH_LABELS[v] })),
            ]}
            onPick={(v) => patchSettings({ flash: v })}
          />
          <ChipRow
            label={captureSettingLabel('torch')}
            value={settings.torch}
            options={[
              { value: undefined, label: '未設定' },
              { value: true, label: '入（点灯）' },
              { value: false, label: '切' },
            ]}
            onPick={(v) => patchSettings({ torch: v })}
          />
          <ChipRow
            label={captureSettingLabel('photoQualityBalance')}
            value={settings.photoQualityBalance}
            options={[
              { value: undefined, label: '未設定' },
              ...(['speed', 'balanced', 'quality'] as const).map((v) => ({
                value: v,
                label: PHOTO_QUALITY_BALANCE_LABELS[v],
              })),
            ]}
            onPick={(v) => patchSettings({ photoQualityBalance: v })}
          />
          <Text style={styles.meta}>
            AEロック／AWBロック／ISO手動／シャッター速度手動は、VisionCameraにAPIがなく未対応です（設定できません。カメラの自動露出・自動ホワイトバランスのまま撮像します）。
          </Text>
        </>
      ) : kind === 'axis-vapix' ? (
        <>
          <Text style={styles.meta}>
            Axis側のAF（フォーカス）はこの画面では制御できません（カメラ側設定のまま撮像します）。
          </Text>
          <ChipRow
            label={captureSettingLabel('axisExposureMode')}
            value={settings.axisExposureMode}
            options={[
              { value: undefined, label: '未設定' },
              ...(['auto', 'hold', 'flickerfree50', 'flickerfree60'] as const).map((v) => ({
                value: v,
                label: AXIS_EXPOSURE_MODE_LABELS[v],
              })),
            ]}
            // Picking the explicit mode replaces the aeLock shorthand
            // (both together is a validation error).
            onPick={(v) => patchSettings({ axisExposureMode: v, aeLock: undefined })}
          />
          {settings.aeLock !== undefined ? (
            <ChipRow
              label={`${captureSettingLabel('aeLock')}（露出モードの略記としてJSONに入っています）`}
              value={settings.aeLock}
              options={[
                { value: undefined, label: '未設定' },
                { value: true, label: '入（ホールド）' },
                { value: false, label: '切（自動）' },
              ]}
              onPick={(v) => patchSettings({ aeLock: v })}
            />
          ) : null}
          <ChipRow
            label={captureSettingLabel('axisWhiteBalanceMode')}
            value={settings.axisWhiteBalanceMode}
            options={[
              { value: undefined, label: '未設定' },
              ...(
                [
                  'auto',
                  'auto_indoor',
                  'auto_outdoor',
                  'hold',
                  'manual',
                  'fixed_outdoor1',
                  'fixed_outdoor2',
                  'fixed_indoor',
                  'fixed_fluor1',
                  'fixed_fluor2',
                ] as const
              ).map((v) => ({ value: v, label: AXIS_WHITE_BALANCE_MODE_LABELS[v] })),
            ]}
            onPick={(v) => patchSettings({ axisWhiteBalanceMode: v, awbLock: undefined })}
          />
          {settings.awbLock !== undefined ? (
            <ChipRow
              label={`${captureSettingLabel('awbLock')}（ホワイトバランスモードの略記としてJSONに入っています）`}
              value={settings.awbLock}
              options={[
                { value: undefined, label: '未設定' },
                { value: true, label: '入（ホールド）' },
                { value: false, label: '切（自動）' },
              ]}
              onPick={(v) => patchSettings({ awbLock: v })}
            />
          ) : null}
          {AXIS_0_100_FIELDS.slice(0, 6).map((key) => (
            <NumericField
              key={key}
              label={`${captureSettingLabel(key)}（0〜100）`}
              value={settings[key]}
              placeholder="空=カメラ側設定のまま"
              integer
              min={0}
              max={100}
              onCommit={(v) => patchSettings({ [key]: v })}
            />
          ))}
          <NumericField
            label={captureSettingLabel('axisMaxExposureTimeUs')}
            value={settings.axisMaxExposureTimeUs}
            placeholder="空=カメラ側設定のまま。例: 10000"
            integer
            min={0}
            exclusiveMin
            onCommit={(v) => patchSettings({ axisMaxExposureTimeUs: v })}
          />
          {AXIS_0_100_FIELDS.slice(6).map((key) => (
            <NumericField
              key={key}
              label={`${captureSettingLabel(key)}（0〜100）`}
              value={settings[key]}
              placeholder="空=カメラ側設定のまま"
              integer
              min={0}
              max={100}
              onCommit={(v) => patchSettings({ [key]: v })}
            />
          ))}
          <ResolutionField
            value={settings.axisResolution}
            onCommit={(v) => patchSettings({ axisResolution: v })}
          />
          <NumericField
            label={`${captureSettingLabel('axisCompression')}（0〜100）`}
            value={settings.axisCompression}
            placeholder="空=既定"
            integer
            min={0}
            max={100}
            onCommit={(v) => patchSettings({ axisCompression: v })}
          />
          <NumericField
            label={captureSettingLabel('axisCamera')}
            value={settings.axisCamera}
            placeholder="空=既定"
            integer
            min={1}
            onCommit={(v) => patchSettings({ axisCamera: v })}
          />
          <Text style={styles.meta}>
            設定した項目だけを撮像前にparam.cgiでカメラへ適用し、撮像後に元の値へ復元します（解像度・圧縮率・カメラ番号はスナップショット取得時の指定です）。param.cgiの項目はカメラ本体全体の設定のため、適用中は同じカメラを使う他の利用者・システムにも影響します。空欄（未設定）の項目はカメラ側設定のままです。
          </Text>
        </>
      ) : kind === 'onvif' ? (
        <Text style={styles.meta}>
          スナップショットURIは画像ソース側で手入力する前提です。露出・ホワイトバランス等の条件ロック（ONVIF
          Imaging service）は未実装のため、この画面では設定できません（カメラ側設定のまま撮像します）。
        </Text>
      ) : (
        <Text style={styles.meta}>
          ファイル／フォルダ読み込みには露出・フォーカス等のロック概念がありません。この撮像条件で設定できる項目はありません。
        </Text>
      )}
      {unsupportedPresent.length ? (
        <Text style={styles.error}>
          JSONに未対応の設定が入っています（{unsupportedPresent.map((key) => `${key}=${String(settings[key])}`).join('、')}）。
          この画像ソースでは適用されず、検証エラーになります。JSONから削除するか、対応する画像ソースに切り替えてください。
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  label: { fontWeight: '600', marginTop: 8 },
  input: { backgroundColor: 'white', borderWidth: 1, borderColor: '#bbb', borderRadius: 8, padding: 10 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { backgroundColor: '#e3edf7', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8, marginRight: 8 },
  chipActive: { backgroundColor: '#90caf9' },
  meta: { color: '#555', fontSize: 12 },
  error: { color: 'red', fontSize: 12 },
});
