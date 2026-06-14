import Svg, { Path } from 'react-native-svg';

type DeleteAlertIconProps = {
  size?: number;
  color?: string;
};

export function DeleteAlertIcon({
  size = 18,
  color = '#FCA5A5',
}: DeleteAlertIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4.5 7.5H19.5"
        stroke={color}
        strokeWidth={1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M9.5 3.75H14.5"
        stroke={color}
        strokeWidth={1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M7.25 7.5V18C7.25 19.2426 8.25736 20.25 9.5 20.25H14.5C15.7426 20.25 16.75 19.2426 16.75 18V7.5"
        stroke={color}
        strokeWidth={1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M10.25 10.5V16.5"
        stroke={color}
        strokeWidth={1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M13.75 10.5V16.5"
        stroke={color}
        strokeWidth={1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
