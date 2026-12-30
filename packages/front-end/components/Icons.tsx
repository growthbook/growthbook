import React from "react";
import { PiInfo } from "react-icons/pi";

export function GBInfo(): React.ReactElement {
  return <PiInfo style={{ color: "var(--violet-11)" }} />;
}

export function GBArrowLeft({ className = "" }): React.ReactElement {
  return (
    <svg
      width="16"
      height="10"
      viewBox="0 0 16 10"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      <path
        d="M16 5H2M2 5L6.14815 1M2 5L6.14815 9"
        stroke="currentColor"
        strokeWidth="1.4"
      />
    </svg>
  );
}
export function GBArrowRight({ className = "" }): React.ReactElement {
  return (
    <svg
      width="16"
      height="10"
      viewBox="0 0 16 10"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      <path
        d="M0 5H14M14 5L9.85185 1M14 5L9.85185 9"
        stroke="currentColor"
        strokeWidth="1.4"
      />
    </svg>
  );
}

export function GBCircleArrowLeft({ className = "" }): React.ReactElement {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      <circle cx="8" cy="8" r="8" fill="currentColor" />
      <path
        d="M9.59961 4.80029L6.28109 8.00029L9.59961 11.2003"
        stroke="white"
        strokeWidth="1.4"
      />
    </svg>
  );
}

export function GBEdit({ className = "", size = 16 }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      <path
        d="M10.8169 1L12.9988 3.18182L7.54421 8.63636L4.27148 9.72727L5.36239 6.45455L10.8169 1Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M11.9091 9.72767V11.9095C11.9091 12.1988 11.7942 12.4763 11.5896 12.6809C11.385 12.8855 11.1075 13.0004 10.8182 13.0004H2.09091C1.80158 13.0004 1.52411 12.8855 1.31952 12.6809C1.11493 12.4763 1 12.1988 1 11.9095V3.18222C1 2.89289 1.11493 2.61541 1.31952 2.41083C1.52411 2.20624 1.80158 2.09131 2.09091 2.09131H4.27273"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
export function GBAddCircle({ className = "" }): React.ReactElement {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M8 16C12.4183 16 16 12.4183 16 8C16 3.58172 12.4183 0 8 0C3.58172 0 0 3.58172 0 8C0 12.4183 3.58172 16 8 16ZM7.20078 4H8.80078V7.20015H12V8.80015H8.80078V12H7.20078V8.80015H4V7.20015L7.20078 7.20015V4Z"
        fill="currentColor"
      />
    </svg>
  );
}

interface GBPremiumBadge extends React.ReactElement {
  shouldDisplay?: boolean;
  size?: "small" | "large";
}
export function GBPremiumBadge({
  className = "",
  shouldDisplay = true,
  prependsText = false,
  size = "large",
}) {
  if (!shouldDisplay) return null;
  return (
    <svg
      width={size === "large" ? "18" : "14"}
      height={size === "large" ? "18" : "14"}
      viewBox="0 0 370.04 370.04"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      style={
        prependsText ? { marginTop: -2, marginRight: 2 } : { marginTop: -2 }
      }
      className={className ?? "text-premium"}
    >
      <path
        d="M341.668,314.412c0,0-41.071-70.588-48.438-83.248c8.382-2.557,17.311-4.815,21.021-11.221
				c6.183-10.674-4.823-28.184-1.933-39.625c2.977-11.775,20.551-21.964,20.551-33.933c0-11.661-18.169-25.284-21.148-36.99
				c-2.91-11.439,8.063-28.968,1.86-39.629c-6.203-10.662-26.864-9.786-35.369-17.97c-8.751-8.422-8.724-29.028-19.279-34.672
				c-10.598-5.665-27.822,5.784-39.589,3.072C207.711,17.515,197.318,0,185.167,0c-12.331,0-31.944,19.868-35.02,20.583
				c-11.761,2.734-29.007-8.687-39.594-2.998c-10.545,5.663-10.48,26.271-19.215,34.707c-8.491,8.199-29.153,7.361-35.337,18.035
				c-6.183,10.672,4.823,28.178,1.934,39.625c-2.897,11.476-21.083,23.104-21.083,36.376c0,11.97,17.618,22.127,20.613,33.896
				c2.911,11.439-8.062,28.966-1.859,39.631c3.377,5.805,11.039,8.188,18.691,10.479c0.893,0.267,2.582,1.266,1.438,2.933
				c-5.235,9.036-47.37,81.755-47.37,81.755c-3.352,5.784-0.63,10.742,6.047,11.023l32.683,1.363
				c6.677,0.281,15.053,5.133,18.617,10.786l17.44,27.674c3.564,5.653,9.219,5.547,12.57-0.236c0,0,48.797-84.246,48.817-84.27
				c0.979-1.144,1.963-0.909,2.434-0.509c5.339,4.546,12.782,9.081,18.994,9.081c6.092,0,11.733-4.269,17.313-9.03
				c0.454-0.387,1.559-1.18,2.367,0.466c0.013,0.026,48.756,83.811,48.756,83.811c3.36,5.776,9.016,5.874,12.569,0.214
				l17.391-27.707c3.554-5.657,11.921-10.528,18.598-10.819l32.68-1.424C342.315,325.152,345.028,320.187,341.668,314.412z
				 M239.18,238.631c-36.136,21.023-79.511,18.77-112.641-2.127c-48.545-31.095-64.518-95.419-35.335-145.788
				c29.516-50.95,94.399-68.928,145.808-40.929c0.27,0.147,0.537,0.299,0.805,0.449c0.381,0.211,0.761,0.425,1.14,0.641
				c15.86,9.144,29.613,22.415,39.461,39.342C308.516,141.955,290.915,208.533,239.18,238.631z"
        fill="currentColor"
      />
      <path
        d="M230.916,66.103c-0.15-0.087-0.302-0.168-0.452-0.254C203.002,49.955,168,48.793,138.665,65.86
				c-43.532,25.326-58.345,81.345-33.019,124.876c7.728,13.284,18.318,23.888,30.536,31.498c1.039,0.658,2.09,1.305,3.164,1.927
				c43.579,25.247,99.568,10.333,124.814-33.244C289.405,147.338,274.495,91.35,230.916,66.103z M241.818,137.344l-15.259,14.873
				c-4.726,4.606-7.68,13.698-6.563,20.203l3.602,21.001c1.116,6.505-2.75,9.314-8.592,6.243l-18.861-9.916
				c-5.842-3.071-15.401-3.071-21.243,0l-18.86,9.916c-5.842,3.071-9.709,0.262-8.593-6.243l3.602-21.001
				c1.116-6.505-1.838-15.597-6.564-20.203l-15.258-14.873c-4.727-4.606-3.249-9.152,3.282-10.102l21.086-3.064
				c6.531-0.949,14.265-6.568,17.186-12.486l9.43-19.107c2.921-5.918,7.701-5.918,10.621,0l9.431,19.107
				c2.921,5.918,10.654,11.537,17.186,12.486l21.086,3.064C245.067,128.192,246.544,132.738,241.818,137.344z"
        fill="currentColor"
      />
    </svg>
  );
}

export function GBCuped({
  className = "",
  size = 20,
  ...otherProps
}): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      {...otherProps}
    >
      <defs>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="0"
          x2="0"
          y2="14"
          id="gradient"
          spreadMethod="pad"
        >
          <stop
            offset="0"
            style={{ stopColor: "rgb(56, 226, 175)", stopOpacity: 0.75 }}
          ></stop>
          <stop
            offset="1"
            style={{ stopColor: "rgb(56, 226, 175)", stopOpacity: 0 }}
          ></stop>
        </linearGradient>
      </defs>
      <path
        style={{
          strokeLinecap: "round",
          stroke: "rgb(22,217,161)",
          strokeWidth: 1.2,
          fill: "url(#gradient)",
        }}
        d="M 2 14.6 C 3 14.161 5.277 14.476 6.277 6.341 C 6.654 1.992 7.297 0.66 8 0.636 C 8.703 0.66 9.346 1.992 9.723 6.341 C 10.723 14.476 13 14.161 14 14.6"
      ></path>
      <path
        style={{
          strokeLinecap: "round",
          stroke: "rgb(204,153,0)",
          // mixBlendMode: "multiply",
        }}
        d="M 0.5 12.056 C 0.5 12.056 2.666 12.09 3.882 9.615 C 5.197 7.448 6.534 6.703 8 6.644 C 9.466 6.703 10.803 7.448 12.118 9.615 C 13.334 12.09 15.5 12.056 15.5 12.056"
      ></path>
    </svg>
  );
}

export function GBSequential({
  className = "",
  size = 20,
  ...otherProps
}): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 13"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      {...otherProps}
    >
      <path
        style={{
          strokeWidth: 0.8,
          stroke: "rgb(61,106,153)",
        }}
        d="m.4,10.1s.72-.15,2.36-4.77c.89-2.51,2.38-2.58,3.2.08,1.42,4.57,2.78,4.74,2.78,4.74"
      />
      <path
        style={{
          strokeWidth: 1,
          stroke: "rgb(61,130,204)",
        }}
        d="m2.66,9.52s.88-.17,2.72-5.37c1-2.83,2.67-2.91,3.6.09,1.6,5.14,3.12,5.33,3.12,5.33"
      />
      <path
        style={{
          strokeWidth: 1.2,
          stroke: "rgb(51,150,255)",
        }}
        d="m4.88,8.94s1.03-.19,3.08-5.96c1.11-3.14,2.97-3.23,4.01.1,1.78,5.71,3.47,5.92,3.47,5.92"
      />
    </svg>
  );
}

export function GBHashLock({
  className = "",
  size = 15,
  ...otherProps
}): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 448 512"
      fill="currentColor"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      {...otherProps}
    >
      <polygon points="173.9,391.6 244.3,389.2 263.5,313.1 192.9,316.6" />
      <path
        d="M400,194h-24v-42C376,68.2,307.8,0,224,0S72,68.2,72,152v42H48c-26.5,0-48,21.5-48,48v222
		c0,26.5,21.5,48,48,48h352c26.5,0,48-21.5,48-48V242C448,215.5,426.5,194,400,194z M152,152c0-39.7,32.3-72,72-72s72,32.3,72,72v42
		H152V152z M344.1,309.1l-35.4,1.8l-19.4,76.8l37-1.3l-11.3,38l-35.4,1.8l-9.7,38.4l-44.9,0.9l9.3-37l-70.6,3.5l-8.8,34.9l-44.9,0.9
		l8.5-33.5l-37.1,1.8l11.3-41.5l36.1-1.3l18.8-74.3l-37.1,1.8l11.3-40.6l36-1.4l9.1-36.1l44.9-0.9l-8.9,35.3l70.4-2.7l8.6-34
		l44.9-0.9l-8.4,33.1l37-1.4L344.1,309.1z"
      />
    </svg>
  );
}

export function GBRemoteEvalIcon({
  className = "",
  size = 18,
  ...otherProps
}): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 430 480"
      fill="currentColor"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      {...otherProps}
    >
      <path
        d="M301.3,215.3h-11.7v-35.2c0-41-33.3-74.3-74.3-74.3s-74.3,33.3-74.3,74.3v35.2h-11.7c-13,0-23.5,10.5-23.5,23.5
	v93.9c0,13,10.5,23.5,23.5,23.5h172.1c13,0,23.5-10.5,23.5-23.5v-93.9C324.8,225.8,314.3,215.3,301.3,215.3z M250.5,215.3h-70.4
	v-35.2c0-19.4,15.8-35.2,35.2-35.2s35.2,15.8,35.2,35.2V215.3z"
      />
      <path
        d="M429.9,159.8c0-21.2,0-42.3,0-63.5c0-9.6-3.9-21.6-22.3-23.9c-3.9-0.5-7.8-0.9-11.6-1.4c-11.9-1.3-23.2-2.6-34.1-5
	c-42.6-9-83.5-27.3-128.7-57.6c-6.1-4.1-10.9-7.3-17.8-7.3s-11.9,3.4-17.7,7.2c-60.5,40.2-115.3,60.6-172.2,64
	C8.1,73.4,0.6,81.1,0.6,98.2c0,13.8,0,27.5,0,41.3c-0.1,38.1-0.1,77.7,0.3,116.5c0.1,13.7,2,27.8,5.4,42.2
	c7.9,33.4,26.1,63.6,55.7,92.2c37.6,36.4,84.7,64.7,144.2,86.3c2.7,1,5.8,1.5,9,1.5c3.9,0,8-0.8,11.4-2.3c3.5-1.5,7-2.9,10.5-4.4
	c14.6-6,29.6-12.3,44.1-19.6c48.1-24.5,84.3-53.2,110.8-87.9c23.4-30.5,35.4-61.1,36.9-93.5c0.3-6.4,0.5-13.3,0.6-20.9
	c0-0.1,0-0.3,0-0.4l0.5-64.5c0-0.3,0-0.6,0-0.8v-1.3L429.9,159.8z M402.1,181.4L402.1,181.4v1.9c0,0.2,0,0.4,0,0.6l-0.5,62.9v2
	c0,0.1,0,0.2,0,0.3c-0.1,7.5-0.3,14.2-0.5,20.4c-1.2,26.8-11.5,52.6-31.5,78.7c-24.1,31.4-57.2,57.6-101.5,80.1
	c-13.5,6.8-28.1,12.9-42.1,18.7c-3.5,1.5-7,2.9-10.5,4.4c-0.1,0-0.2,0-0.3,0c-55.4-20.2-99.1-46.3-133.6-79.8
	c-25.7-25.1-41.6-51-48.3-79.4c-3-12.5-4.5-24.8-4.6-36.4c-0.4-38.7-0.3-78-0.3-116.2c0-13.6,0-27,0-40.6
	c61.7-4,120.5-25.8,184.9-68.5c0.5-0.4,1.2-0.8,2-1.3c0.6,0.4,1.3,0.9,2,1.3c47.6,32,93,52.2,138.6,61.9c12.3,2.6,24.8,4,36.8,5.3
	c3.2,0.4,6.3,0.7,9.4,1.1c0,20,0,40.1,0,60.1L402.1,181.4z"
      />
    </svg>
  );
}

export function GBHeadingArrowLeft({
  className = "",
  size = 16,
  ...otherProps
}): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      xmlns="http://www.w3.org/2000/svg"
      fill="currentColor"
      viewBox="0 0 16 16"
      className={className}
      {...otherProps}
    >
      <path
        fillRule="evenodd"
        d="M8 3a5 5 0 1 0 4.546 2.914.5.5 0 0 1 .908-.417A6 6 0 1 1 8 2z"
      />
      <path d="M8 4.466V.534a.25.25 0 0 1 .41-.192l2.36 1.966c.12.1.12.284 0 .384L8.41 4.658A.25.25 0 0 1 8 4.466" />
    </svg>
  );
}

export function ChartLineExploreIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="none">
      <path
        fill="currentColor"
        d="M8.48 12.434a.469.469 0 0 1-.468.469h-5.24a.469.469 0 0 1-.47-.469V2.122a.469.469 0 1 1 .938 0v3.967l2.973-2.6a.469.469 0 0 1 .59-.022l2.82 1.96 3.465-2.407a.47.47 0 1 1 .617.703L9.955 6.38a.469.469 0 0 1-.59.023l-2.82-1.959L3.24 7.334v4.631h4.772a.469.469 0 0 1 .468.47Z"
      />
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M14.042 12.858a.466.466 0 0 1-.663 0l-1.192-1.19a2.343 2.343 0 1 1 .666-.665l1.19 1.19a.47.47 0 0 1 0 .665Zm-3.144-1.738a1.405 1.405 0 1 0 0-2.811 1.405 1.405 0 0 0 0 2.81Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

export function VisualizationAddIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 12 12"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        d="M9.1123 5.7998C9.23658 5.7998 9.35546 5.84965 9.44336 5.9375C9.53122 6.02536 9.581 6.14431 9.58105 6.26855V8.14355H11.4561C11.5803 8.14355 11.6992 8.19341 11.7871 8.28125C11.875 8.36911 11.9248 8.48806 11.9248 8.6123C11.9248 8.73662 11.875 8.85643 11.7871 8.94434C11.6992 9.032 11.5802 9.08105 11.4561 9.08105H9.58105V10.9561C9.58105 11.0804 9.53127 11.2002 9.44336 11.2881C9.35549 11.3758 9.23644 11.4248 9.1123 11.4248C8.98817 11.4248 8.86912 11.3758 8.78125 11.2881C8.69334 11.2002 8.64355 11.0804 8.64355 10.9561V9.08105H6.76855C6.64442 9.08105 6.52537 9.032 6.4375 8.94434C6.34959 8.85643 6.2998 8.73662 6.2998 8.6123C6.29986 8.48806 6.34964 8.36911 6.4375 8.28125C6.5254 8.1934 6.64428 8.14355 6.76855 8.14355H8.64355V6.26855C8.64361 6.14431 8.69339 6.02536 8.78125 5.9375C8.86915 5.84965 8.98803 5.7998 9.1123 5.7998ZM0.771484 0.15332C0.895689 0.15332 1.01465 0.202284 1.10254 0.290039C1.19045 0.377947 1.24023 0.49775 1.24023 0.62207V4.58887L4.21289 1.98926C4.29378 1.91845 4.39648 1.8771 4.50391 1.87305C4.61128 1.86903 4.71678 1.90232 4.80273 1.9668L7.62402 3.92578L11.0879 1.52051C11.1333 1.47555 11.1875 1.44026 11.2471 1.41699C11.3065 1.39378 11.3698 1.38257 11.4336 1.38477C11.4975 1.38699 11.5604 1.40232 11.6182 1.42969C11.6759 1.45705 11.7274 1.49594 11.7695 1.54395C11.8117 1.59196 11.8436 1.64819 11.8633 1.70898C11.8829 1.76974 11.8898 1.83389 11.8838 1.89746C11.8777 1.96104 11.8589 2.02311 11.8281 2.0791C11.7974 2.13497 11.7554 2.18448 11.7051 2.22363L7.95508 4.87988C7.87425 4.9505 7.77133 4.99107 7.66406 4.99512C7.55669 4.99914 7.45119 4.96585 7.36523 4.90137L4.54395 2.94336L1.24023 5.83398V10.4658H6.01172C6.13592 10.4658 6.2549 10.5148 6.34277 10.6025C6.43068 10.6904 6.48047 10.8103 6.48047 10.9346C6.48034 11.0587 6.43057 11.1778 6.34277 11.2656C6.2549 11.3534 6.13592 11.4033 6.01172 11.4033H0.771484C0.647279 11.4033 0.528314 11.3534 0.44043 11.2656C0.352637 11.1778 0.302864 11.0587 0.302734 10.9346V0.62207C0.302734 0.49775 0.352522 0.377947 0.44043 0.290039C0.528314 0.202284 0.647279 0.15332 0.771484 0.15332Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function AreaChartIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 15 15"
      fill="none"
    >
      <g clipPath="url(#clip0_333_25667)">
        <path
          d="M1.875 2.34375C2.13388 2.34375 2.34375 2.55362 2.34375 2.8125V8.3418L5.31641 5.74121L5.38184 5.69238C5.54305 5.5946 5.75115 5.60242 5.90625 5.71875L9.35156 8.30273L12.8164 5.27246C12.9548 5.1514 13.1509 5.12238 13.3184 5.19824C13.4858 5.27424 13.5938 5.44107 13.5938 5.625V12.1875C13.5938 12.4464 13.3839 12.6562 13.125 12.6562H1.875C1.61612 12.6562 1.40625 12.4464 1.40625 12.1875V2.8125C1.40625 2.55362 1.61612 2.34375 1.875 2.34375ZM9.68359 9.25879C9.5169 9.40464 9.27095 9.41415 9.09375 9.28125L5.64746 6.69629L2.34375 9.58691V11.7188H12.6562V6.65723L9.68359 9.25879Z"
          fill="currentColor"
        />
      </g>
      <defs>
        <clipPath id="clip0_333_25667">
          <rect width="15" height="15" fill="currentColor" />
        </clipPath>
      </defs>
    </svg>
  );
}

// Where an item sits, or would sit, in a list: at an end, between two others,
// or right next to one.
export type Position = "first" | "last" | "between" | "before" | "after";

const POSITION_LIGHT = "var(--gray-a7)";
const POSITION_DARK = "var(--gray-11)";

function PositionNextToOne() {
  return (
    <>
      <rect y="1" width="9" height="5" rx="1" fill={POSITION_LIGHT} />
      <rect y="9" width="9" height="6" rx="1.5" fill={POSITION_DARK} />
      <path
        d="M11.25 2.5C15.75 5.5 15.75 10 11.25 13.5M11.25 9.75v3.75H15"
        fill="none"
        stroke={POSITION_DARK}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  );
}

function PositionInStack({ between }: { between: boolean }) {
  return (
    <>
      <rect width="11" height="4" rx="1" fill={POSITION_LIGHT} />
      <rect
        y={between ? 12 : 5.25}
        width="11"
        height="4"
        rx="1"
        fill={POSITION_LIGHT}
      />
      <rect
        x="4"
        y={between ? 4.5 : 9}
        width="12"
        height="7"
        rx="1.5"
        fill={POSITION_DARK}
      />
    </>
  );
}

export function GBPosition({
  position,
  horizontal = false,
  dimmed = false,
  className = "",
}: {
  position: Position;
  // The list runs left to right.
  horizontal?: boolean;
  dimmed?: boolean;
  className?: string;
}): React.ReactElement {
  const flipped = position === "first" || position === "before";
  const turn = horizontal ? "rotate(-90 8 8)" : "";
  const flip = flipped ? "matrix(1 0 0 -1 0 16)" : "";
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
      className={className}
      opacity={dimmed ? 0.5 : undefined}
    >
      <g transform={`${turn} ${flip}`}>
        {position === "before" || position === "after" ? (
          <PositionNextToOne />
        ) : (
          <PositionInStack between={position === "between"} />
        )}
      </g>
    </svg>
  );
}
