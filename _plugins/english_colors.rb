# frozen_string_literal: true

module AKS
  # Build both locales from the same collection. A source detail gets an English
  # URL only if its translated page is actually added to this build.
  class EnglishColors < Jekyll::Generator
    priority :high

    def generate(site)
      swatches = site.data.fetch("en_color_thumbnails")
      site.collections.fetch("colors").docs.each do |color|
        data = color.data
        next unless color.write? && data["show_page"] == true

        code = data.fetch("code")
        name = data["title_en"].to_s.strip
        next if name.empty?

        swatch = swatches[code]
        page = Jekyll::PageWithoutAFile.new(site, site.source, "en/colors/#{code}", "index.html")
        page.content = ""
        page.data.merge!(
          "layout" => "color-single",
          "lang" => "en",
          "color_code" => code,
          "color_data" => color.to_liquid,
          "swatch_available" => !swatch.nil?,
          "title" => "#{code} #{name} Color PPF",
          "description" => description(data, swatch)
        )
        # Never use a missing swatch or a different color's photo as the share image.
        if swatch
          original = swatch.fetch("original")
          page.data["image"] = "#{original.fetch('path')}?v=#{original.fetch('sha256')[0, 16]}"
        else
          page.data["image"] = "https://aks-ppf.github.io/images/ui/products/COLOR-PPF-HERO-BN.png"
        end
        site.pages << page
        data["english_url"] = page.url
      end
    end

    private

    def description(data, swatch)
      material = data["material"].to_s.strip
      film = material.empty? ? "paint protection film" : "#{material} paint protection film"
      intro = "Explore #{data['title_en']} (#{data['code']}), #{film} from the #{data['series']} collection."
      if !data["image_car"].to_s.strip.empty?
        "#{intro} See how this finish looks on a vehicle."
      elsif swatch
        "#{intro} View the swatch and compare it with other AKS colors."
      else
        "#{intro} Check a physical film sample to confirm the color and finish."
      end
    end
  end
end
