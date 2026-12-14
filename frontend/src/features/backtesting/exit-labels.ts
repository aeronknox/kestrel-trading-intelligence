/** How a backtest trade ended, in words. */
export const EXIT_LABEL: Record<string, string> = {
  signal: "Exit signal",
  stop_loss: "Stop-loss",
  take_profit: "Take-profit",
  trailing_stop: "Trailing stop",
  time_limit: "Time limit",
  end_of_data: "End of data",
  margin_call: "Margin call",
};
