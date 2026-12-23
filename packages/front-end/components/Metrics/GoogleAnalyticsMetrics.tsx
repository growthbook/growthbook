import { FC, HTMLProps } from "react";
import { MetricType } from "shared/types/metric";

export function googleAnalyticsMetricOptions(
  type: MetricType,
): { value: string; label: string }[] {
  if (type === "binomial") {
    return [
      { value: "ga:bounceRate", label: "Bounce Rate" },
      ...new Array(20).fill(1).flatMap((_, i) => [
        { value: `ga:goal${i + 1}Starts`, label: `Goal ${i + 1} Starts` },
        {
          value: `ga:goal${i + 1}Completions`,
          label: `Goal ${i + 1} Completions`,
        },
      ]),
    ];
  }
  if (type === "count") {
    return [
      { value: "ga:adsenseAdsViewed", label: "AdSense Impressions" },
      { value: "ga:adsenseAdsClicks", label: "AdSense Clicks" },
      { value: "ga:adsenseRevenue", label: "AdSense Revenue" },
      { value: "ga:impressions", label: "Adwords Impressions" },
      { value: "ga:adClicks", label: "Adwords Clicks" },
      { value: "ga:pageviews", label: "Page Views" },
      { value: "ga:uniquePageviews", label: "Page Views (Unique)" },
      { value: "ga:productCheckouts", label: "Product Checkouts" },
      { value: "ga:searchUniques", label: "Searches (Unique)" },
      { value: "ga:sessions", label: "Sessions" },
      { value: "ga:goalValueAll", label: "Total Goal Value" },
      { value: "ga:transactions", label: "Transactions" },
      { value: "ga:transactionRevenue", label: "Transaction Revenue" },
    ];
  }
  if (type === "duration") {
    return [
      { value: "ga:avgPageLoadTime", label: "Page Load Time" },
      { value: "ga:avgSessionDuration", label: "Session Duration" },
      { value: "ga:avgTimeOnPage", label: "Time on Page" },
    ];
  }
  return [];
}

const GoogleAnalyticsMetrics: FC<{
  type: MetricType;
  inputProps: HTMLProps<HTMLSelectElement>;
}> = ({ type, inputProps }) => {
  return (
    <div className="form-group">
      GA Metric
      <select required className="form-control" {...inputProps}>
        <option value="">Choose...</option>
        {googleAnalyticsMetricOptions(type).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
};

export default GoogleAnalyticsMetrics;
