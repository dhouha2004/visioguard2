import { forwardRef } from 'react';
import { TextInput, type TextInputProps } from 'react-native';

type RecordingSafePasswordInputProps = Omit<
  TextInputProps,
  'onChangeText' | 'secureTextEntry' | 'value'
> & {
  value: string;
  onChangeText: (value: string) => void;
  revealed?: boolean;
};

export const RecordingSafePasswordInput = forwardRef<
  TextInput,
  RecordingSafePasswordInputProps
>(function RecordingSafePasswordInput(
  {
    value,
    onChangeText,
    revealed = false,
    ...props
  },
  ref
) {
  return (
    <TextInput
      {...props}
      ref={ref}
      value={value}
      autoCapitalize="none"
      autoCorrect={false}
      secureTextEntry={!revealed}
      onChangeText={onChangeText}
    />
  );
});
