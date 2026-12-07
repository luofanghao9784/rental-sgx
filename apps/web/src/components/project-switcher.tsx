'use client';

import React from 'react';
import { MwSelect } from './mw-select';

export interface ProjectOption {
  id: string;
  name: string;
}

/**
 * 项目切换器（时光序版）。
 *
 * 参考实现绑定的是全房通「店面 / 城市」工作上下文切换接口；时光序是
 * 项目—楼栋—房间三层，没有店面与城市维度，因此这里改成受控组件：
 * 选项与当前值由页面传入，页面自己决定数据来源（原型阶段是 mock，
 * 接入接口后换成 TanStack Query）。切换后的持久化同样由页面负责，
 * 组件不做任何隐式写请求。
 */
export function ProjectSwitcher({
  options,
  value,
  onChange,
  loading = false,
  disabled = false,
  className,
}: {
  options: ProjectOption[];
  value: string | null;
  onChange: (projectId: string) => void;
  loading?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  if (loading) {
    return (
      <span
        className="inline-flex h-8 items-center rounded-[8px] border border-[#dce4ec] bg-white px-2.5 text-[12px] text-[#8b8fa3]"
        data-testid="project-switcher-loading"
      >
        项目加载中…
      </span>
    );
  }

  if (options.length === 0) {
    return (
      <span
        className="inline-flex h-8 items-center rounded-[8px] border border-dashed border-[#dce4ec] px-2.5 text-[12px] text-[#8b8fa3]"
        data-testid="project-switcher-empty"
      >
        暂无项目
      </span>
    );
  }

  return (
    <MwSelect
      aria-label="当前项目"
      size="sm"
      className={className ?? 'min-w-[160px]'}
      value={value ?? ''}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.name}
        </option>
      ))}
    </MwSelect>
  );
}
