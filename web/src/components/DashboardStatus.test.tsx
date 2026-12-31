import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import DeviceHeader from "@/components/DeviceHeader";
import ErrorBanner from "@/components/ErrorBanner";
import { LocaleProvider } from "@/components/LocaleProvider";
import MonitoringAlerts from "@/components/MonitoringAlerts";
import StatFigures from "@/components/StatFigures";

const select = () => {};
const missing = {
  device_ip: "192.0.2.13",
  device_name: "设备3",
  dry: false,
  disable: false,
};

test("fleet totals present coverage and actionable faults alongside online rate", () => {
  const html = renderToStaticMarkup(
    <LocaleProvider initialLocale="zh">
      <StatFigures
        figures={[
          {
            id: "lines",
            label: "时段在线率",
            value: "99.9%",
            sub: "当前在线 15 / 16",
          },
          { id: "upload", label: "上传", value: "0.0 KB/s" },
          { id: "cpu", label: "CPU 使用率之和", value: "114.0%" },
        ]}
        dimmed={false}
        cpuDevices={2}
      >
        <MonitoringAlerts
          allDevices
          scopeNote="当前合计仅含 2/3 台设备"
          missing={[missing]}
          interruptions={[{ device: "192.0.2.11", name: "设备1", count: 1 }]}
          onSelectDevice={select}
          onInspect={select}
        />
      </StatFigures>
    </LocaleProvider>,
  );
  expect(html.indexOf("仅含 2/3")).toBeLessThan(html.indexOf("99.9"));
  expect(html).toContain("设备3 · 近 5 分钟无采样");
  expect(html).toContain("设备1 · 1 条未连接");
  expect(html.match(/<button /g)).toHaveLength(2);
  expect(html).toContain("2 台上报 CPU");
  expect(html).toContain("设备缺样不计为断线");
  expect(html).toContain("0.0");
});

test("history-only devices have no management link, dry devices describe write access", () => {
  const props = {
    deviceIp: missing.device_ip,
    deviceName: missing.device_name,
    dry: true,
    disable: false,
    details: [],
    loading: false,
    hours: 24 as const,
    onHoursChange: select,
  };
  const render = (historical: boolean) =>
    renderToStaticMarkup(
      <LocaleProvider initialLocale="zh">
        <DeviceHeader {...props} historical={historical} />
      </LocaleProvider>,
    );
  expect(render(true)).toContain("仅历史记录");
  expect(render(true)).not.toContain("/manage/");
  expect(render(false)).toContain("管理页仍可修改配置");
  expect(render(false)).toContain("/manage/");
});

test("technical errors are disclosed separately from partial refresh guidance", () => {
  const html = renderToStaticMarkup(
    <ErrorBanner
      partial
      detail="Speed is unavailable"
      technical="/api/speed 503"
      onRetry={select}
      retrying={false}
    />,
  );
  expect(html).toContain("Some data could not be refreshed.");
  expect(html).toContain("Speed is unavailable");
  expect(html).toMatch(/<details[^>]*>.*\/api\/speed 503.*<\/details>/);
  expect(html).not.toContain("Nothing has loaded yet");
});
